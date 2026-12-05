import { Button } from "@astryxdesign/core/Button";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { HOUSE_PERSON_STATUS_NOTE_MAX, type HousePersonStatus } from "@penelope/contract";

import { type PersonStatusChange, Refused } from "../model/api.ts";
import { PersonNoteLine, PersonSleepLine } from "./PersonStatus.tsx";
import { words } from "./words.ts";

type Edit = { kind: "sleep" | "note"; value: string };

function parseWakeTime(value: string): string | undefined {
  const date = new Date(value);
  if (!(date.getTime() > Date.now())) return undefined;
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  return local === value ? date.toISOString() : undefined;
}

export function PersonProfileStatus({ status, change, online }: {
  status: HousePersonStatus;
  change: ((change: PersonStatusChange) => Promise<void>) | undefined;
  online: boolean;
}) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const sleepHeading = useRef<HTMLHeadingElement>(null);
  const noteHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<Edit["kind"] | undefined>(undefined);
  const noteHint = useId();
  const count = edit?.kind === "note" ? [...edit.value].length : 0;
  const invalidNote = edit?.kind === "note" && (count > HOUSE_PERSON_STATUS_NOTE_MAX ||
    !/[^\p{White_Space}\p{Cf}]/u.test(edit.value) ||
    /[\p{Cc}\p{Cs}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u.test(edit.value));
  const blocked = !online || sending;

  useLayoutEffect(() => {
    if (edit || !returnFocus.current) return;
    (returnFocus.current === "sleep" ? sleepHeading : noteHeading).current?.focus();
    returnFocus.current = undefined;
  }, [edit]);

  const start = (kind: Edit["kind"], value = "") => {
    setError(undefined);
    setEdit({ kind, value });
  };
  const finish = (kind: Edit["kind"]) => {
    if (edit) returnFocus.current = kind;
    setEdit(null);
    setError(undefined);
  };
  const save = async (request: PersonStatusChange) => {
    if (!change || blocked) return;
    setSending(true);
    setError(undefined);
    try {
      await change(request);
      finish(request.kind);
    } catch (error) {
      setError(error instanceof Refused && error.status === 400 ? words.personStatusInvalid :
        error instanceof Refused && error.status === 403 ? words.personStatusForbidden : words.personStatusUnconfirmed);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="profile-person-status">
      {(status.sleep || change) && (
        <section className="profile-status-section">
          <h3 ref={sleepHeading} tabIndex={-1}>{words.personSleep}</h3>
          <PersonSleepLine sleep={status.sleep} profile />
          {change && (edit?.kind === "sleep" ? (
            <form className="profile-status-form" onSubmit={(event) => {
              event.preventDefault();
              const wake_at = edit.value ? parseWakeTime(edit.value) : undefined;
              if (edit.value && wake_at === undefined) {
                setError(words.futureWake);
                return;
              }
              void save({ kind: "sleep", body: wake_at === undefined ? { state: "asleep" } : { state: "asleep", wake_at } });
            }}>
              <label>{words.wakePlan}
                <input type="datetime-local" value={edit.value} readOnly={sending} autoFocus onChange={(event) => start("sleep", event.currentTarget.value)} />
              </label>
              <div className="profile-status-actions">
                <Button type="submit" label={words.goToSleep} size="lg" isDisabled={blocked} />
                <Button label={words.cancelPersonStatus} size="lg" variant="ghost" isDisabled={sending} onClick={() => finish("sleep")} />
              </div>
            </form>
          ) : (
            <Button label={status.sleep?.state === "asleep" ? words.wokeUp : words.goToSleep} size="lg" variant="secondary"
              isDisabled={blocked || edit !== null}
              onClick={() => status.sleep?.state === "asleep" ? void save({ kind: "sleep", body: { state: "awake" } }) : start("sleep")} />
          ))}
        </section>
      )}
      {(status.note || change) && (
        <section className="profile-status-section">
          <h3 ref={noteHeading} tabIndex={-1}>{words.statusNote}</h3>
          {edit?.kind !== "note" && (status.note ? <PersonNoteLine note={status.note} profile /> : <p className="resident-state">{words.noStatusNote}</p>)}
          {change && (edit?.kind === "note" ? (
            <form className="profile-status-form" onSubmit={(event) => {
              event.preventDefault();
              if (!invalidNote) void save({ kind: "note", body: { text: edit.value } });
            }}>
              <input type="text" dir="auto" aria-label={words.statusNote} aria-describedby={noteHint} value={edit.value} readOnly={sending} autoFocus
                onChange={(event) => start("note", event.currentTarget.value)} />
              <p id={noteHint} className="profile-note-time">
                {words.statusNoteCount(count, HOUSE_PERSON_STATUS_NOTE_MAX)}
                {invalidNote && edit.value && ` ・ ${words.statusNoteInvalid(HOUSE_PERSON_STATUS_NOTE_MAX)}`}
              </p>
              <div className="profile-status-actions">
                <Button type="submit" label={words.savePersonStatus} size="lg" isDisabled={blocked || invalidNote} />
                <Button label={words.cancelPersonStatus} size="lg" variant="ghost" isDisabled={sending} onClick={() => finish("note")} />
                {status.note && <Button label={words.deleteStatusNote} size="lg" variant="ghost" isDisabled={blocked} onClick={() => void save({ kind: "note", body: { text: null } })} />}
              </div>
            </form>
          ) : (
            <Button label={status.note ? words.editStatusNote : words.writeStatusNote} size="lg" variant="secondary" isDisabled={blocked || edit !== null}
              onClick={() => start("note", status.note?.text)} />
          ))}
        </section>
      )}
      {change && <p className="profile-status-message" role="status">{error ?? (!online ? words.down : sending ? words.savingPersonStatus : null)}</p>}
    </div>
  );
}
