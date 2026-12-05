import { Button } from "@astryxdesign/core/Button";
import { type Ref, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";

import { HOUSE_PERSON_STATUS_NOTE_MAX, type HousePersonStatus } from "@penelope/contract";

import { type PersonStatusChange, Refused } from "../model/api.ts";
import { PersonNoteLine, PersonSleepLine } from "./PersonStatus.tsx";
import { words } from "./words.ts";

type Section = PersonStatusChange["kind"];
type Edit = { kind: "sleep"; value: string; reschedule: boolean } | { kind: "note"; value: string };
type Issue = { kind: Section; text: string; invalid?: boolean };

export type PersonStatusEditor = { dismissEdit: () => boolean };
export type PersonProfileStatusProps = {
  status: HousePersonStatus;
  change: ((change: PersonStatusChange) => Promise<void>) | undefined;
  online: boolean;
};

function localDateTime(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 23);
}

function parseWakeTime(value: string): string | undefined {
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!parts) return undefined;
  const [, minute, second = "00", fraction = ""] = parts;
  const local = `${minute}:${second}.${fraction.padEnd(3, "0")}`;
  const date = new Date(local);
  return date.getTime() > Date.now() && localDateTime(date) === local ? date.toISOString() : undefined;
}

export function PersonProfileStatus({ status, change, online, ref }: PersonProfileStatusProps & { ref: Ref<PersonStatusEditor> }) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [sending, setSending] = useState<Section>();
  const [issue, setIssue] = useState<Issue>();
  const inFlight = useRef(false);
  const sleepHeading = useRef<HTMLHeadingElement>(null);
  const noteHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<Section>(undefined);
  const wakeField = useRef<HTMLInputElement>(null);
  const sleepMessage = useId();
  const noteMessage = useId();
  const noteHint = useId();
  const count = edit?.kind === "note" ? [...edit.value].length : 0;
  const invalidNote = edit?.kind === "note" && (count > HOUSE_PERSON_STATUS_NOTE_MAX ||
    !/[^\p{White_Space}\p{Cf}]/u.test(edit.value) ||
    /[\p{Cc}\p{Cs}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u.test(edit.value));
  const blocked = !online || sending !== undefined;
  const asleep = status.sleep?.state === "asleep" ? status.sleep : undefined;
  const rescheduleUnavailable = edit?.kind === "sleep" && edit.reschedule && !asleep;

  useLayoutEffect(() => {
    if (edit || !returnFocus.current) return;
    (returnFocus.current === "sleep" ? sleepHeading : noteHeading).current?.focus();
    returnFocus.current = undefined;
  }, [edit]);

  const start = (edit: Edit) => {
    setIssue(undefined);
    setEdit(edit);
  };
  const finish = () => {
    if (edit) returnFocus.current = edit.kind;
    setEdit(null);
    setIssue(undefined);
  };
  useImperativeHandle(ref, () => ({
    dismissEdit: () => {
      if (inFlight.current) return true;
      if (!edit) return false;
      finish();
      return true;
    },
  }));

  const save = async (request: PersonStatusChange) => {
    if (!change || !online || inFlight.current) return;
    inFlight.current = true;
    setSending(request.kind);
    setIssue(undefined);
    try {
      await change(request);
      finish();
    } catch (error) {
      const invalid = error instanceof Refused && error.status === 400;
      const text = invalid ? words.personStatusInvalid : error instanceof Refused && error.status === 403 ?
        words.personStatusForbidden : words.personStatusUnconfirmed;
      setIssue({ kind: request.kind, invalid, text });
    } finally {
      inFlight.current = false;
      setSending(undefined);
    }
  };

  if (!change && !status.sleep && !status.note) return null;
  const sleepIssue = issue?.kind === "sleep" ? issue : undefined;
  const noteIssue = issue?.kind === "note" ? issue : undefined;
  const message = (kind: Section) => {
    if (issue?.kind === kind) return issue.text;
    if (!online && (edit?.kind ?? "sleep") === kind) return words.down;
    if (sending === kind) return words.savingPersonStatus;
    if (kind === "sleep" && rescheduleUnavailable) return words.wakePlanUnavailable;
  };

  return (
    <div className="profile-person-status">
      {(status.sleep || change) && (
        <section className="profile-status-section">
          <h3 ref={sleepHeading} tabIndex={-1}>{words.personSleep}</h3>
          <PersonSleepLine sleep={status.sleep} profile />
          {change && (edit?.kind === "sleep" ? (
            <form className="profile-status-form" noValidate onSubmit={(event) => {
              event.preventDefault();
              if (inFlight.current || !online || rescheduleUnavailable) return;
              const wake_at = edit.value ? parseWakeTime(edit.value) : undefined;
              if (wakeField.current?.validity.badInput || (edit.value && wake_at === undefined)) {
                setIssue({ kind: "sleep", invalid: true, text: words.futureWake });
                return;
              }
              void save({ kind: "sleep", body: wake_at === undefined ? { state: "asleep" } : { state: "asleep", wake_at } });
            }}>
              <label>{words.wakePlan}
                <input ref={wakeField} type="datetime-local" value={edit.value} readOnly={sending !== undefined} autoFocus
                  aria-invalid={sleepIssue?.invalid || undefined} aria-describedby={sleepIssue || rescheduleUnavailable ? sleepMessage : undefined}
                  onChange={(event) => start({ ...edit, value: event.currentTarget.value })} />
              </label>
              <div className="profile-status-actions">
                <Button type="submit" label={edit.reschedule ? words.savePersonStatus : words.goToSleep} size="lg" variant="primary" isDisabled={blocked || rescheduleUnavailable} />
                <Button type="button" label={words.cancelPersonStatus} size="lg" variant="ghost" isDisabled={sending !== undefined} onClick={finish} />
                <Button type="button" label={words.clearWakePlan} size="lg" variant="ghost" isDisabled={sending !== undefined} onClick={() => {
                  if (wakeField.current) {
                    wakeField.current.value = "";
                    wakeField.current.focus();
                  }
                  start({ ...edit, value: "" });
                }} />
              </div>
            </form>
          ) : (
            <div className="profile-status-actions">
              <Button label={asleep ? words.wokeUp : words.goToSleep} size="lg" variant="secondary" isDisabled={blocked || edit !== null}
                onClick={() => asleep ? void save({ kind: "sleep", body: { state: "awake" } }) : start({ kind: "sleep", value: "", reschedule: false })} />
              {asleep && <Button label={words.changeWakePlan} size="lg" variant="secondary" isDisabled={blocked || edit !== null} onClick={() => {
                const date = new Date(asleep.wake_at ?? "");
                start({ kind: "sleep", value: Number.isFinite(date.getTime()) ? localDateTime(date) : "", reschedule: true });
              }} />}
            </div>
          ))}
          {change && <p id={sleepMessage} className={sleepIssue || rescheduleUnavailable ? "profile-status-error" : "profile-status-message"} role="status">{message("sleep")}</p>}
        </section>
      )}
      {(status.note || change) && (
        <section className="profile-status-section">
          <h3 ref={noteHeading} tabIndex={-1}>{words.statusNote}</h3>
          {edit?.kind !== "note" && (status.note ? <PersonNoteLine note={status.note} profile /> : <p className="resident-state">{words.noStatusNote}</p>)}
          {change && (edit?.kind === "note" ? (
            <form className="profile-status-form" onSubmit={(event) => {
              event.preventDefault();
              if (inFlight.current || !online || invalidNote) return;
              void save({ kind: "note", body: { text: edit.value } });
            }}>
              <input type="text" dir="auto" aria-label={words.statusNote} aria-invalid={(invalidNote && edit.value !== "") || noteIssue?.invalid || undefined}
                aria-describedby={noteIssue ? `${noteHint} ${noteMessage}` : noteHint} value={edit.value} readOnly={sending !== undefined} autoFocus
                onChange={(event) => start({ ...edit, value: event.currentTarget.value })} />
              <p id={noteHint} className="profile-note-time">
                {words.statusNoteCount(count, HOUSE_PERSON_STATUS_NOTE_MAX)}
                {invalidNote && edit.value && <span className="profile-status-error">{` ・ ${words.statusNoteInvalid(HOUSE_PERSON_STATUS_NOTE_MAX)}`}</span>}
              </p>
              <div className="profile-status-actions">
                <Button type="submit" label={words.savePersonStatus} size="lg" variant="primary" isDisabled={blocked || invalidNote} />
                <Button type="button" label={words.cancelPersonStatus} size="lg" variant="ghost" isDisabled={sending !== undefined} onClick={finish} />
                {status.note && <Button type="button" label={words.deleteStatusNote} size="lg" variant="ghost" isDisabled={blocked} onClick={() => void save({ kind: "note", body: { text: null } })} />}
              </div>
            </form>
          ) : (
            <Button label={status.note ? words.editStatusNote : words.writeStatusNote} size="lg" variant="secondary" isDisabled={blocked || edit !== null}
              onClick={() => start({ kind: "note", value: status.note?.text ?? "" })} />
          ))}
          {change && <p id={noteMessage} className={noteIssue ? "profile-status-error" : "profile-status-message"} role="status">{message("note")}</p>}
        </section>
      )}
    </div>
  );
}
