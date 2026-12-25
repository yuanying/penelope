import { A2uiSurface, createComponentImplementation, type ReactA2uiComponentProps } from "@a2ui/react";
import { Catalog, type FunctionImplementation, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core";
import { Fragment, type ReactNode, useMemo } from "react";

import type { HouseWidgetInput } from "@penelope/contract";
import { tones, validateWidget, widgetCatalog } from "@penelope/house-widgets";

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

const api = (name: string) => widgetCatalog.components.get(name)!;
const components = [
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

function surfaceFor(input: HouseWidgetInput) {
  const { widget } = validateWidget(input);
  if (!widget) return;
  const processor = new MessageProcessor([catalog], undefined, { validationConfig: STRICT_VALIDATION });
  const surfaceId = "widget", version = "1.0";
  processor.processMessages([
    { version, createSurface: { surfaceId, catalogId: catalog.id } },
    { version, updateDataModel: { surfaceId, path: "/", value: widget.data } },
    { version, updateComponents: { surfaceId, components: widget.components } },
  ]);
  return processor.getSurface(surfaceId);
}

export default function WidgetContent({ title, components, data, children }: HouseWidgetInput & { children?: ReactNode }) {
  const surface = useMemo(() => surfaceFor({ title, components, data: data ?? {} }), [title, components, data]);
  if (!surface) return <p>この置きものを表示できません。画面を再読み込みしてください。</p>;
  return <div className="widget-content"><A2uiSurface surface={surface} />{children}</div>;
}
