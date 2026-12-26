import { createContext, useContext, useId, useState } from "react";

import type { HouseWidgetInputs } from "@penelope/contract";
import { initialValue, type WidgetField } from "@penelope/house-widgets";

type Value = HouseWidgetInputs[string];
type Entry = { id: string; label: string; value: Value; text: string };
export type Draft = Entry & { room: string; widget: string; appearance: number | null };
export type Form = {
  drafts: Map<string, Draft>;
  old: Draft[];
  discard: () => void;
  edit: ((entry: Entry) => void) | undefined;
};

export const Fields = createContext<{
  fields: Map<string, WidgetField>;
  form: Form | undefined;
  errors: Map<string, string>;
  preview: boolean;
}>({ fields: new Map(), errors: new Map(), form: undefined, preview: false });

export function Field({ id }: { id: string }) {
  const { fields, form, errors, preview } = useContext(Fields);
  const field = fields.get(id)!;
  const value = form?.drafts.get(id)?.value ?? initialValue(field);
  const error = errors.get("/inputs/" + id);
  const hint = useId();
  const label = <>{field.label}{field.required && <span className="widget-required">必須</span>}</>;
  const props = {
    disabled: !preview && !form?.edit, required: field.required, "aria-invalid": !!error || undefined,
    "aria-describedby": error ? hint : undefined,
  };
  const edit = (value: Value) => {
    const text = field.component === "ChoicePicker" && Array.isArray(value)
      ? field.options.filter(o => value.includes(o.value)).map(o => o.label).join("、")
      : typeof value === "boolean" ? value ? "チェックあり" : "" : String(value);
    form?.edit?.({ id, label: field.label, value, text });
  };

  function control() {
    if (field.component === "CheckBox") {
      return <label className="widget-check"><input {...props} type="checkbox" checked={value === true}
        onChange={event => edit(event.target.checked)} />{label}</label>;
    }
    if (field.component === "ChoicePicker") {
      const selected = Array.isArray(value) ? value : [];
      if (field.variant === "multipleSelection") {
        return <fieldset aria-describedby={props["aria-describedby"]} aria-invalid={props["aria-invalid"]}>
          <legend>{label}</legend>
          {field.options.map(option => <label key={option.value} className="widget-check">
            <input disabled={props.disabled} type="checkbox" checked={selected.includes(option.value)}
              onChange={event => edit(field.options.filter(o => o === option ? event.target.checked : selected.includes(o.value)).map(o => o.value))} />
            {option.label}
          </label>)}
        </fieldset>;
      }
      return <label>{label}<select {...props} className="widget-input" value={selected[0] ?? ""}
        onChange={event => edit(event.target.value ? [event.target.value] : [])}>
        <option value="">選んでください</option>
        {field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>;
    }
    return <label>{label}
      {field.component === "TextField" && field.variant === "longText"
        ? <textarea {...props} className="widget-input" rows={3} value={String(value)} onChange={event => edit(event.target.value)} />
        : <input {...props} className="widget-input" name={id} type={field.component === "DateTimeInput" ? "date" : "text"}
          value={String(value)} onChange={event => edit(event.target.value)} />}
    </label>;
  }

  return <div className="widget-field">
    {control()}
    {error && <span id={hint} role="alert">{error}</span>}
  </div>;
}

export function OldDrafts({ form }: { form: Form }) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(form.old.map(d => d.text).join("\n"));
      setMessage("コピーしました。");
    } catch {
      setMessage("コピーできませんでした。文を選択してコピーしてください。");
    }
  }
  return <section className="widget-old">
    <strong>置きものが変わりました</strong>
    <p>前の書きかけは新しい欄に引き継ぎません。</p>
    {form.old.map((draft, i) => <div key={i}>
      <bdi>{draft.label}</bdi>
      <span>{draft.text}</span>
    </div>)}
    <button type="button" onClick={() => void copy()}>書きかけをコピー</button>
    <button type="button" onClick={form.discard}>破棄</button>
    <span role="status">{message}</span>
  </section>;
}
