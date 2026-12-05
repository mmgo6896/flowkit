import { moment as obsidianMoment } from "obsidian";
import type MomentDefault from "moment";
import type { Moment as M, MomentInput as MI } from "moment";

/** obsidian re-exports moment as a namespace type; expose it as the callable it really is */
export const moment = obsidianMoment as unknown as typeof MomentDefault;
export type Moment = M;
export type MomentInput = MI;
