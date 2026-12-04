import { HOUSE_EXPRESSIONS, type HouseExpression, type HouseOwnerStock, type HouseOwnerStockCatalog, type HouseOwnerStockPicture, type HouseStockOrderDraft, type HouseStockProgressWithOrders } from "@penelope/contract";

export type StockPose = HouseOwnerStockCatalog["poses"][number];
export type StockOrder = HouseOwnerStock["orders"][number];

export const faces: Record<HouseExpression, string> = {
  neutral: "ふつう", happy: "うれしい", laughing: "笑っている", surprised: "びっくり", thinking: "考え中",
  worried: "心配", sad: "悲しい", sleepy: "眠い", angry: "怒っている",
};
export const faceName = (face: HouseExpression | null) => face === null ? "顔なし" : faces[face];
export const imageUrl = (id: string) => `/api/camera/images/${encodeURIComponent(id)}`;
export const sampleUrl = (agent: string, sample: string) => `/api/agents/${encodeURIComponent(agent)}/samples/${encodeURIComponent(sample)}`;

const fits = (pose: StockPose, face: HouseExpression) => pose.faceless || !pose.moods || pose.moods.includes(face);

export function poolFaces(poses: StockPose[]): HouseExpression[] {
  return HOUSE_EXPRESSIONS.filter((face) => poses.some((pose) => !pose.named && !pose.faceless && fits(pose, face)));
}

export function orderDraft(outfit_id: string, face: HouseExpression | null, pose: StockPose | undefined, count: number): HouseStockOrderDraft {
  if (pose?.faceless) return { outfit_id, face: null, pose_id: pose.id, count };
  return {
    outfit_id, face: face !== null && (!pose || fits(pose, face)) ? face : pose?.moods?.[0] ?? "neutral",
    ...(pose ? { pose_id: pose.id } : {}), count,
  };
}

export function validOrder(draft: HouseStockOrderDraft, catalog: HouseOwnerStockCatalog): boolean {
  if (!catalog.outfits.some(({ id }) => id === draft.outfit_id)) return false;
  if (draft.pose_id === undefined) return poolFaces(catalog.poses).some((face) => face === draft.face);
  const pose = catalog.poses.find(({ id }) => id === draft.pose_id);
  return pose !== undefined && (draft.face === null ? pose.faceless === true : !pose.faceless && fits(pose, draft.face));
}

export function currentPlan(stock: HouseOwnerStock): HouseStockProgressWithOrders | undefined {
  const { drawer, status } = stock;
  return status?.outfit_id && drawer && "targets" in drawer && drawer.avatar_revision === status.avatar_revision && drawer.mood_face === status.mood_face
    ? drawer : undefined;
}

type Counts = { unused: number; used: number };
function count(pictures: HouseOwnerStockPicture[]): Counts {
  const used = pictures.filter((picture) => picture.used).length;
  return { unused: pictures.length - used, used };
}

export type StockRow = Counts & {
  key: string;
  face: HouseExpression | null;
  pose?: StockPose;
  target?: number;
  orderable: boolean;
};

export function stockRows(stock: HouseOwnerStock, outfit: string, pictures: HouseOwnerStockPicture[], poseFace: HouseExpression) {
  const poses = stock.catalog?.poses ?? [];
  const plan = stock.status?.outfit_id === outfit ? currentPlan(stock) : undefined;
  const mood = plan?.mood_face;
  const pool = pictures.filter(({ slot }) => slot === "pool");
  const poolRows: StockRow[] = poolFacesAndFaceless(pool, mood).map((face) => {
    const candidates = poses.filter((pose) => !pose.named && (face === null ? pose.faceless : fits(pose, face) && (face === mood || !pose.faceless)));
    const target = plan && face !== null && candidates.length > 0
      ? face === mood ? plan.targets.current_mood : plan.targets.other_moods : undefined;
    const faceless = candidates.find((pose) => pose.faceless);
    const canOrderRandom = face !== null && candidates.some((pose) => !pose.faceless);
    return {
      key: `pool/${face}`, face,
      ...count(pool.filter((pic) => pic.face === face || (face === mood && pic.face === null))),
      ...(target === undefined ? {} : { target }),
      ...(canOrderRandom || !faceless ? {} : { pose: faceless }),
      orderable: canOrderRandom || faceless !== undefined,
    };
  });
  const poseRow = (pose: StockPose, face: HouseExpression): StockRow => {
    const shownFace = pose.faceless ? null : face;
    const target = plan && pose.named && face === mood && fits(pose, face) ? plan.targets.named : undefined;
    return {
      key: `pose/${pose.id}`, face: shownFace, pose, orderable: fits(pose, face),
      ...count(pictures.filter((pic) => pic.pose.id === pose.id && pic.face === shownFace && (target === undefined || pic.slot === "named"))),
      ...(target === undefined ? {} : { target }),
    };
  };
  const gaps = [...poolRows, ...(mood ? poses.filter((pose) => pose.named).map((pose) => poseRow(pose, mood)) : [])]
    .filter(({ target, unused }) => target !== undefined && unused < target)
    .sort((a, b) => a.unused - b.unused);
  return { ...count(pictures), pool: poolRows, poses: poses.map((pose) => poseRow(pose, poseFace)), gaps };
}

function poolFacesAndFaceless(pictures: HouseOwnerStockPicture[], mood: HouseExpression | undefined): (HouseExpression | null)[] {
  return mood === undefined && pictures.some(({ face }) => face === null) ? [...HOUSE_EXPRESSIONS, null] : [...HOUSE_EXPRESSIONS];
}

type Drawing = HouseStockProgressWithOrders["items"][number];
type QueueRow = { key: string; label: string } & (
  | { kind: "refill"; progress: Drawing }
  | { kind: "order"; order: StockOrder; progress?: Drawing }
);

export function stockQueue(stock: HouseOwnerStock): QueueRow[] {
  const labels = stockNames(stock);
  const orders = new Map(stock.orders.map((order) => [order.id, order]));
  const plan = currentPlan(stock);
  const orderRow = (order: StockOrder, progress?: Drawing): QueueRow => ({
    key: order.id, kind: "order", order,
    label: `${labels.outfit(order.outfit_id)} ・ ${faceName(order.face)} ・ ${order.pose_id === undefined ? "おまかせ" : labels.pose(order.pose_id)}`,
    ...(progress && !order.blocked && !stock.stock_full ? { progress } : {}),
  });
  const queue: QueueRow[] = [];
  for (const progress of stock.drawer?.items ?? []) {
    const { target } = progress;
    if (target.slot === "order") {
      const order = orders.get(target.order_id);
      if (order) queue.push(orderRow(order, progress));
      orders.delete(target.order_id);
    } else if (plan) {
      const pool = target.slot === "pool";
      queue.push({ kind: "refill", key: pool ? `pool/${target.face}` : `pose/${target.pose_id}`, progress,
        label: pool ? `${faceName(target.face)} ・ おまかせ` : labels.pose(target.pose_id) });
    }
  }
  return [...queue, ...Array.from(orders.values(), (order) => orderRow(order))];
}

export function stockNames(stock: HouseOwnerStock) {
  const outfits = new Map(stock.catalog?.outfits.map(({ id, name }) => [id, name]));
  const poses = new Map(stock.pictures.map(({ pose }) => [pose.id, pose.name]));
  for (const { id, name } of stock.catalog?.poses ?? []) poses.set(id, name);
  return { outfit: (id: string) => outfits.get(id) ?? id, pose: (id: string) => poses.get(id) ?? id };
}

export function stockOutfits(stock: HouseOwnerStock) {
  const selected = stock.status?.outfit_id;
  const catalog = new Map(stock.catalog?.outfits.map((outfit) => [outfit.id, outfit]));
  const names = stockNames(stock);
  const ids = new Set([
    ...(selected ? [selected] : []), ...catalog.keys(), ...stock.pictures.map(({ outfit_id }) => outfit_id),
  ]);
  return [...ids].map((id) => catalog.get(id) ?? { id, name: names.outfit(id) });
}
