import type { HouseConversationRef, HousePersonView } from "@penelope/contract";

import type { Route } from "./route.ts";
import { directWith, myOuting, myRoom } from "./session.ts";

export type PrimaryPane = "plan" | "place" | "peek";

type LayoutInput = {
  house: HousePersonView;
  route: Route;
  width: "phone" | "desktop" | "wide";
  panel?: "profile" | "stock" | "approvals" | "dm" | undefined;
  agent?: string | undefined;
  entryRoom?: string | undefined;
  wasShowingOuting?: boolean;
};

// Pane placement and conversation access follow the Web screen rules in docs/house/screen.md.
export function layoutOf({ house, route, width, panel, agent, entryRoom, wasShowingOuting }: LayoutInput) {
  const phone = width === "phone";
  const wide = width === "wide";
  const myRoomId = myRoom({ house });
  const mine = house.rooms.find(({ id }) => id === myRoomId);
  const peeked = route.at === "peek" ? house.rooms.find(({ id }) => id === route.room) : undefined;
  const selected = route.at === "talk" ? house.rooms.find(({ id }) => id === route.room) : undefined;
  const conversation = selected ?? mine;
  const directKey = panel === "dm" && agent ? { kind: "dm", agent_id: agent } as const : undefined;
  const directAvailability = directKey && directWith(house, directKey.agent_id);

  const hidePeek = panel !== undefined && (width === "desktop" || (wide && panel !== "stock"));
  const visiblePeek = hidePeek ? undefined : peeked;
  const drawerPeek = width === "desktop" && visiblePeek !== undefined;
  const swapped = visiblePeek !== undefined && (phone || (wide && (panel === "stock" || visiblePeek.id === mine?.id)));
  const sidePeek = wide && visiblePeek !== undefined && !swapped;
  const readable = wide || (panel === undefined && !drawerPeek);
  const peekReadable = panel === undefined || (wide && panel === "stock");

  const outing = myOuting(house);
  const outingOpen = outing?.open === true && mine === undefined && (house.location_sharing?.outing?.companions.length ?? 0) > 0;
  const showPlaceOnPhone = route.at === "talk" || (route.at === "outing" && outing !== undefined);
  const automaticOuting = !phone && !swapped && route.at !== "outing" && conversation === undefined;
  const keepClosedOuting = automaticOuting && outing?.open === false && wasShowingOuting === true;
  const outingKey = outing && (route.at === "outing" || (conversation === undefined && outingOpen) || keepClosedOuting)
    ? { kind: "outing" } as const : undefined;
  const talkKey = outingKey ?? (conversation === undefined ? undefined : { kind: "room", room_id: conversation.id } as const);
  const access: "member" | "entering" | "read-only" = outingKey ? (outingOpen ? "member" : "read-only")
    : conversation !== undefined && conversation.id === mine?.id ? "member"
    : entryRoom !== undefined && entryRoom === conversation?.id ? "entering"
    : "read-only";

  const primary: PrimaryPane = swapped ? "peek"
    : !phone || showPlaceOnPhone ? "place"
    : "plan";

  // History can be fetched for a hidden peek or for two panes. Only one conversation is reported as foreground.
  const viewedRoom = peeked?.id ?? selected?.id;
  const viewedOuting = outingKey !== undefined && primary === "place";
  const foreground: HouseConversationRef | undefined = panel === "dm" ? (directAvailability ? directKey : undefined)
    : visiblePeek && peekReadable ? { kind: "room", room_id: visiblePeek.id }
    : !readable ? undefined
    : primary === "place" ? talkKey
    : undefined;

  return {
    primary, mine, selected,
    sidebar: !phone ? {
      shownRooms: [primary === "place" && talkKey?.kind === "room" ? talkKey.room_id : undefined, visiblePeek?.id],
      outingShown: viewedOuting,
    } : undefined,
    peeked, hidePeek, visiblePeek, swapped, sidePeek, drawerPeek, peekReadable,
    conversation, outing, outingOpen, automaticOuting, keepClosedOuting, talkKey, access,
    directKey, directAvailability, readable, viewedRoom, viewedOuting, foreground,
    placeNarrow: phone || (wide && (panel === "stock" || panel === "dm")),
  };
}
