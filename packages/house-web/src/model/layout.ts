import type { HouseConversationRef, HousePersonView } from "@penelope/contract";

import type { Route } from "./route.ts";
import { directWith, myOuting, myRoom } from "./session.ts";

export type PrimaryPane = "plan" | "place" | "peek" | "direct";

type LayoutInput = {
  house: HousePersonView;
  route: Route;
  width: "phone" | "desktop" | "wide";
  preferFolded: boolean;
  profile?: "profile" | "stock" | undefined;
  entryRoom?: string | undefined;
  wasShowingOuting?: boolean;
};

// Pane placement and conversation access follow the Web screen rules in docs/house/screen.md.
export function layoutOf({ house, route, width, preferFolded, profile, entryRoom, wasShowingOuting }: LayoutInput) {
  const phone = width === "phone";
  const wide = width === "wide";
  const folded = wide || (width === "desktop" && preferFolded);
  const myRoomId = myRoom({ house });
  const mine = house.rooms.find(({ id }) => id === myRoomId);
  const peeked = route.at === "peek" ? house.rooms.find(({ id }) => id === route.room) : undefined;
  const selected = route.at === "talk" ? house.rooms.find(({ id }) => id === route.room) : undefined;
  const conversation = selected ?? mine;
  const directKey = route.at === "dm" ? { kind: "dm", agent_id: route.agent } as const : undefined;
  const directAvailability = directKey && directWith(house, directKey.agent_id);

  // The wide profile takes the peek's slot without unmounting it. Stock leaves the peek in place of the main conversation.
  const hidePeek = wide && profile === "profile";
  const visiblePeek = hidePeek ? undefined : peeked;
  const swapped = visiblePeek !== undefined && (!wide || profile === "stock" || visiblePeek.id === mine?.id);
  const sidePeek = visiblePeek !== undefined && !swapped;
  const readable = wide || profile === undefined;
  const peekReadable = profile === undefined || (wide && profile === "stock");

  const outing = myOuting(house);
  const outingOpen = outing?.open === true && mine === undefined && (house.location_sharing?.outing?.companions.length ?? 0) > 0;
  const showPlaceOnPhone = route.at === "talk" || (route.at === "outing" && outing !== undefined);
  const automaticOuting = !phone && !swapped && directKey === undefined && route.at !== "outing" && conversation === undefined;
  const keepClosedOuting = automaticOuting && outing?.open === false && wasShowingOuting === true;
  const outingKey = outing && (route.at === "outing" || (conversation === undefined && outingOpen) || keepClosedOuting)
    ? { kind: "outing" } as const : undefined;
  const talkKey = outingKey ?? (conversation === undefined ? undefined : { kind: "room", room_id: conversation.id } as const);
  const access: "member" | "entering" | "read-only" = outingKey ? (outingOpen ? "member" : "read-only")
    : conversation !== undefined && conversation.id === mine?.id ? "member"
    : entryRoom !== undefined && entryRoom === conversation?.id ? "entering"
    : "read-only";

  const primary: PrimaryPane = directKey !== undefined ? "direct"
    : swapped ? "peek"
    : !phone || showPlaceOnPhone ? "place"
    : "plan";

  // History can be fetched for a hidden peek or for two panes. Only one conversation is reported as foreground.
  const viewedRoom = peeked?.id ?? selected?.id;
  const viewedOuting = outingKey !== undefined && primary === "place";
  const foreground: HouseConversationRef | undefined = !readable ? undefined
    : directKey ? (directAvailability ? directKey : undefined)
    : visiblePeek ? { kind: "room", room_id: visiblePeek.id }
    : primary === "place" ? talkKey
    : undefined;

  return {
    primary, folded, mine, selected,
    wideFloor: wide ? {
      shownRooms: [primary === "place" && talkKey?.kind === "room" ? talkKey.room_id : undefined, visiblePeek?.id],
      outingShown: viewedOuting,
    } : undefined,
    peeked, hidePeek, visiblePeek, swapped, sidePeek, peekReadable,
    conversation, outing, outingOpen, automaticOuting, keepClosedOuting, talkKey, access,
    directKey, directAvailability, readable, viewedRoom, viewedOuting, foreground,
    placeNarrow: phone || (wide && profile === "stock") || (!folded && peeked !== undefined),
    openTalkFromTile: phone || directKey !== undefined || (selected !== undefined && selected.id !== mine?.id),
  };
}
