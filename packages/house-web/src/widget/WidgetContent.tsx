import { A2uiSurface, createComponentImplementation, type ReactA2uiComponentProps } from "@a2ui/react";
import { Catalog, type FunctionImplementation, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core";
import { ButtonApi } from "@a2ui/web_core/v1_0";
import { createContext, Fragment, type ReactNode, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { isWidgetContext, type HousePersonWidget, type HouseWidgetInput, type HouseWidgetPress } from "@penelope/contract";
import { buttonAction, canRenderWidget, initialValue, isInput, tones, validateInputs, widgetCatalog, type WidgetPreview } from "@penelope/house-widgets";

import { LockIcon } from "../ui/DmIcons.tsx";
import { PeopleIcon } from "../ui/icons.tsx";
import { Field, Fields, type Form, OldDrafts } from "./Fields.tsx";

type Children = (string | { id: string; basePath: string })[];
type Layout = { children: Children; weight?: number; direction?: string; justify?: string; align?: string };

function group(horizontal: boolean, { props, buildChild }: ReactA2uiComponentProps<Layout>) {
  const justify = props.justify?.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
  return <div className={horizontal ? "widget-row" : "widget-column"} style={{ flexGrow: props.weight, justifyContent: justify, alignItems: props.align }}>
    {props.children.map((child, i) => <Fragment key={i}>
      {typeof child === "string" ? buildChild(child) : buildChild(child.id, child.basePath)}
    </Fragment>)}
  </div>;
}

type Content = Pick<HouseWidgetInput, "title" | "components" | "data"> & Pick<HousePersonWidget, "actions">;
type Options = {
  images?: WidgetPreview["images"];
  author?: string;
  onPress?: ((press: HouseWidgetPress | undefined) => void) | undefined;
  preview?: boolean;
  form?: Form;
};
const Buttons = createContext<{ labels: Map<string, ReactNode>; enabled: boolean }>({ labels: new Map(), enabled: false });

function Button({ context, props, buildChild }: ReactA2uiComponentProps<{ child: string; weight?: number; action: () => Promise<void> }>) {
  const { labels, enabled } = useContext(Buttons);
  const id = useId();
  return <div className="widget-action" style={{ flexGrow: props.weight }}>
    <span id={id}>{labels.get(context.componentModel.id)}</span>
    <button type="button" disabled={!enabled} aria-describedby={id}
      data-widget-button={JSON.stringify([context.componentModel.id, context.dataContext.path])}
      onClick={event => { if (event.detail < 2) void props.action(); }}>{buildChild(props.child)}</button>
  </div>;
}

const Images = createContext<WidgetPreview["images"]>({});

function Picture({ props }: ReactA2uiComponentProps<{ asset: string; alt: string }>) {
  const images = useContext(Images);
  const image = Object.hasOwn(images, props.asset) && images[props.asset];
  const [status, setStatus] = useState<"loading" | "failed" | "ready">("loading");
  if (!image) return <span>{props.alt}</span>;
  return <span className="widget-image" data-status={status}>
    <img {...image} alt={props.alt} onLoad={() => setStatus("ready")} onError={() => setStatus("failed")} />
    <span aria-hidden="true">{props.alt}</span>
  </span>;
}

const api = (name: string) => widgetCatalog.components.get(name)!;
const components = [
  ...["TextField", "ChoicePicker", "CheckBox", "DateTimeInput"].map(name =>
    createComponentImplementation(api(name), ({ context }) => <Field id={context.componentModel.id} />)),
  createComponentImplementation(ButtonApi, Button),
  createComponentImplementation(api("Image"), Picture),
  createComponentImplementation(api("Text"), ({ props }) =>
    <span style={{ flexGrow: props.weight }} className={props.variant === "caption" ? "widget-caption" : undefined}>{props.text}</span>),
  createComponentImplementation(api("Row"), view => group(true, view)),
  createComponentImplementation(api("Column"), view => group(false, view)),
  createComponentImplementation(api("List"), view => group(view.props.direction === "horizontal", view)),
  createComponentImplementation(api("Card"), ({ props, buildChild }) => <div className="widget-card" style={{ flexGrow: props.weight }}>{buildChild(props.child)}</div>),
  createComponentImplementation(api("Divider"), ({ props }) => <hr aria-orientation={props.axis} style={{ flexGrow: props.weight }} />),
  createComponentImplementation(api("Badge"), ({ props }) =>
    <span className="widget-badge" data-tone={tones.find(tone => tone === props.tone) ?? "neutral"}>{props.text}</span>),
  createComponentImplementation(api("Progress"), ({ props }) =>
    <progress max={100} value={Number.isFinite(props.value) ? Math.min(100, Math.max(0, props.value)) : 0} />),
];

const date = widgetCatalog.functions.get("formatDate")!;
const localDate: FunctionImplementation = {
  ...date,
  execute(args, context) {
    const value = args.value;
    if (typeof value !== "string" || args.format === "ISO" || !/(Z|[+-]\d\d:\d\d)$/i.test(value)) {
      return date.execute(args, context);
    }
    const instant = new Date(value);
    if (Number.isNaN(instant.getTime())) return "";
    const local = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000);
    return date.execute({ ...args, value: local.toISOString() }, context);
  },
};
const catalog = new Catalog(widgetCatalog.id, "1.0", components,
  Array.from(widgetCatalog.functions.values(), fn => fn === date ? localDate : fn));

function surfaceFor(components: Content["components"]) {
  const processor = new MessageProcessor([catalog], undefined, { validationConfig: STRICT_VALIDATION });
  const surfaceId = "widget", version = "1.0";
  processor.processMessages([
    { version, createSurface: { surfaceId, catalogId: catalog.id } },
    { version, updateComponents: { surfaceId, components } },
  ]);
  return processor.getSurface(surfaceId);
}

export default function WidgetContent({ title, components, data, actions, author, onPress, preview, form, children, images }: Content & Options & { children?: ReactNode }) {
  const valid = useMemo(() => canRenderWidget({ title, components, data: data ?? {}, ...(actions && { actions }) }),
    [title, components, data, actions]);
  const surface = useMemo(() => valid ? surfaceFor(components) : undefined, [valid, components]);
  useLayoutEffect(() => { surface?.dataModel.set("/", data ?? {}); }, [surface, data]);
  const fields = useMemo(() => new Map(components.filter(isInput).map(c => [c.id, c])), [components]);
  const [errors, setErrors] = useState(new Map<string, string>());
  const content = useRef<HTMLDivElement>(null);
  const labels = useMemo(() => {
    const labels = new Map<string, ReactNode>();
    for (const component of components) {
      const name = buttonAction(component);
      if (!name) continue;
      const action = actions?.[name];
      const inputs = action?.inputs;
      const publish = action?.kind === "patch";
      labels.set(component.id, <>
        {inputs && <span className="widget-sends">送る欄：{inputs.map((id, i) =>
          <Fragment key={id}>{i > 0 && "、"}<bdi>{fields.get(id)?.label}</bdi></Fragment>)}</span>}
        <span className="widget-audience">
          {publish ? <PeopleIcon width={15} height={15} /> : <LockIcon />}
          <span>{publish ? inputs ? "置きものを見られる全員に公開" : "置きものを変更" : `${author ?? "作者"}に連絡`}</span>
        </span>
      </>);
    }
    return labels;
  }, [components, actions, author, fields]);
  useEffect(() => {
    if (!surface || !onPress) return;
    const subscription = surface.onAction.subscribe(({ name, sourceComponentId, context }) => {
      const ids = actions?.[name]?.inputs;
      const values = ids && Object.fromEntries(ids.map(id => [id, form?.drafts.get(id)?.value ?? initialValue(fields.get(id)!)]));
      const { inputs, problems } = validateInputs(components, ids, values);
      const errors = new Map(problems.map(p => [p.path, p.message]));
      for (const date of content.current?.querySelectorAll<HTMLInputElement>('input[type="date"]') ?? []) {
        if (ids?.includes(date.name) && date.validity.badInput) {
          errors.set("/inputs/" + date.name, "日付を最後まで入れるか、消してください。");
        }
      }
      setErrors(errors);
      if (errors.size) {
        requestAnimationFrame(() => content.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not(fieldset), fieldset[aria-invalid="true"] input')?.focus());
        return;
      }
      onPress(isWidgetContext(context) ? { action: name, component: sourceComponentId, context, ...(inputs && { inputs }) } : undefined);
    });
    return () => subscription.unsubscribe();
  }, [surface, onPress, actions, components, fields, form]);
  if (!surface) return <p>この置きものを表示できません。画面を再読み込みしてください。</p>;
  return <div ref={content} className="widget-content" onChangeCapture={() => {
    if (errors.size) setErrors(new Map());
  }}>
    {!!form?.old.length && <OldDrafts form={form} />}
    <Buttons.Provider value={{ labels, enabled: !!onPress || !!preview }}>
      <Fields.Provider value={{ fields, form, errors, preview: !!preview }}>
        <Images.Provider value={images ?? {}}><A2uiSurface surface={surface} /></Images.Provider>
      </Fields.Provider>
    </Buttons.Provider>
    {errors.has("/inputs") && <p role="alert">{errors.get("/inputs")}</p>}
    {children}
  </div>;
}
