import { Button } from "@astryxdesign/core/Button";
import { useEffect, useId, useState } from "react";

import type { HouseLocationRead, HouseLocationSharing, HousePersonView, HousePlace } from "@penelope/contract";

import type { Api } from "../model/api.ts";
import { PhoneIcon, PinIcon } from "./icons.tsx";
import { keyOf, ResidentAvatar, type Shown } from "./residents.tsx";
import { dayOf, timeOf, words } from "./words.ts";

const timestamp = (at: string) => {
  const day = dayOf(at);
  return day === words.today ? timeOf(at) : `${day} ${timeOf(at)}`;
};

export function PlaceLine({ location }: { location: HousePlace | null }) {
  return (
    <div className="place-line">
      <PinIcon width={14} height={14} />
      {location ? <><span className="place-name">{location.place}</span><time dateTime={location.measured_at}>{timestamp(location.measured_at)}</time></> : <span>{words.unknownPlace}</span>}
    </div>
  );
}

function MeasuredAt({ at }: { at: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(clock);
  }, []);
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  return <time dateTime={at}>{words.measuredAt(timestamp(at), words.ago(minutes))}</time>;
}

export function OwnWhereabouts({ sharing, direct, residents, load }: {
  sharing: HouseLocationSharing;
  direct: HousePersonView["direct"];
  residents: ReadonlyMap<string, Shown>;
  load: Api["locationReads"];
}) {
  const heading = useId();
  const { outing, sender } = sharing;
  const location = outing?.location;
  const placeNote = outing
    ? (sender ? words.unknownNoPlace : words.unknownNoSender)
    : (sender ? words.notSharedInRoomBody : words.notSharedInRoomNoSender);
  const told = direct.flatMap(({ agent_id }) => residents.get(keyOf({ kind: "agent", id: agent_id })) ?? []);
  return (
    <>
      <section className="own-place" aria-labelledby={heading}>
        <header className="own-place-head">
          <h3 id={heading}>{words.whereabouts}</h3>
          <span className="own-place-only">{words.whereaboutsOnlyYou}</span>
        </header>
        <div className={location ? "own-place-now" : "own-place-now own-place-off"}>
          <p className="own-place-name">
            {location ? <><PinIcon width={20} height={20} /><span>{location.place}</span></> : outing ? words.unknownPlace : words.notSharedInRoom}
          </p>
          <p className="own-place-sub">
            {location ? <MeasuredAt at={location.measured_at} /> : placeNote}
          </p>
        </div>
        <dl className="own-place-facts">
          <dt>{words.toldTo}</dt>
          <dd>
            {told.length > 0 ? (
              <>
                <span className="own-place-faces" aria-hidden>{told.map((agent) => <ResidentAvatar key={agent.id} resident={agent} size={24} plain />)}</span>
                <span translate="no">{told.map(({ name }) => name).join("・")}</span>
              </>
            ) : null}
            <small>{words.toldToNote}</small>
          </dd>
          <dt>{words.sender}</dt>
          <dd>
            <span className="own-place-sender"><PhoneIcon width={14} height={14} />{sender ? <span translate="no">{sender.name}</span> : words.noSender}</span>
            <small>{words.senderNote}</small>
          </dd>
        </dl>
      </section>
      <LocationReads load={load} residents={residents} />
    </>
  );
}

type Reads = { kind: "loading" | "failed" } | { kind: "ready"; reads: HouseLocationRead[] };
const SHOWN_READS = 3;

function LocationReads({ load, residents }: { load: Api["locationReads"]; residents: ReadonlyMap<string, Shown> }) {
  const heading = useId();
  const [state, setState] = useState<Reads>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void load().then(
      ({ reads }) => { if (active) setState({ kind: "ready", reads }); },
      () => { if (active) setState({ kind: "failed" }); },
    );
    return () => { active = false; };
  }, [load, attempt]);
  const list = (reads: HouseLocationRead[]) => (
    <ul className="requests" role="list">
      {reads.map(({ agent, requested_at }, i) => (
        <li key={`${agent.id}:${requested_at}:${i}`} className="request">
          <ResidentAvatar resident={residents.get(keyOf(agent)) ?? agent} size={24} plain />
          <span className="request-name" translate="no">{agent.name}</span>
          <time dateTime={requested_at}>{timestamp(requested_at)}</time>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="own-place own-requests" aria-labelledby={heading}>
      <header className="own-place-head">
        <h3 id={heading}>{words.locationReads}</h3>
        <span className="own-place-only">{words.locationReadsSpan}</span>
      </header>
      <p className="own-place-sub">{words.locationReadsNote}</p>
      {state.kind === "ready" ? state.reads.length === 0 ? (
        <p className="own-place-sub">{words.locationReadsEmpty}</p>
      ) : (
        <>
          {list(state.reads.slice(0, SHOWN_READS))}
          {state.reads.length > SHOWN_READS ? (
            <details className="requests-more">
              <summary>{words.locationReadsMore(state.reads.length - SHOWN_READS)}</summary>
              {list(state.reads.slice(SHOWN_READS))}
            </details>
          ) : null}
        </>
      ) : state.kind === "loading" ? <p role="status" className="own-place-sub">{words.locationReadsLoading}</p> : (
        <>
          <p role="alert" className="own-place-sub">{words.locationReadsFailed}</p>
          <Button label={words.devicesRetry} variant="secondary" size="sm" onClick={() => { setState({ kind: "loading" }); setAttempt(attempt + 1); }} />
        </>
      )}
    </section>
  );
}
