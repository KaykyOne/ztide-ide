// What the companion may change about the user's projects: their name and tab
// icon (canopy_edit_project), and which are open, asleep, pinned and in what
// order (canopy_organize_projects).
//
// ztide's own settings only. Nothing here writes inside a project folder, and
// two things are left out on purpose: deleting a project, and its run commands
// — a command the companion could write and then start is a shell, which it is
// denied everywhere else.
import type { Project } from "./projects";
import { iconFromPickedFile, normalizeProjectIcon, type ProjectIcon } from "./projectIcon";

const MAX_NAME_CHARS = 80;
/** Same ceiling as the dialog's "Image…": the file is shrunk to a tab icon. */
export const MAX_ICON_SOURCE_BYTES = 4 * 1024 * 1024;

export interface ProjectEdit {
  project: string;
  name?: string;
  icon?: string;
}

export interface OrganizeRequest {
  open: string[];
  hibernate: string[];
  close: string[];
  pin: string[];
  unpin: string[];
  order: string[];
}

export interface ChangeResult {
  project: string;
  change: string;
  done: boolean;
  error?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function findProject<T extends Pick<Project, "name">>(projects: readonly T[], name: string): T {
  const wanted = name.trim().toLowerCase();
  const found = projects.filter((p) => p.name.trim().toLowerCase() === wanted);
  if (found.length === 1) return found[0];
  throw new Error(
    found.length
      ? `more than one project is called "${name}" — the user has to rename one first`
      : `no project called "${name}" — the projects are: ${projects.map((p) => p.name).join(", ")}`,
  );
}

export function parseEdits(raw: unknown): ProjectEdit[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("changes must be a non-empty list");
  return raw.map((item) => {
    const v = (item ?? {}) as Record<string, unknown>;
    if (typeof v.project !== "string" || !v.project.trim()) throw new Error("every change needs a project");
    for (const key of ["name", "icon"] as const) {
      if (v[key] !== undefined && (typeof v[key] !== "string" || !v[key].trim())) {
        throw new Error(`${key} must be non-empty text`);
      }
    }
    if (v.name === undefined && v.icon === undefined) {
      throw new Error(`nothing to change for ${v.project}: give a name, an icon, or both`);
    }
    return {
      project: v.project,
      name: (v.name as string | undefined)?.trim(),
      icon: (v.icon as string | undefined)?.trim(),
    };
  });
}

export interface IconFile {
  root: string;
  path: string;
}

export type IconRequest =
  | { kind: "auto" }
  | { kind: "set"; icon: ProjectIcon }
  | IconFile[];

/** Read an `icon` argument. A file must be inside the project's own folders:
 *  this ends in a file read on the companion's say-so. A relative path gives
 *  one candidate per component. */
export function parseIcon(raw: string, roots: readonly string[]): IconRequest {
  const value = raw.trim();
  if (value === "auto") return { kind: "auto" };
  if (value === "none") return { kind: "set", icon: { kind: "none" } };
  if (!/[\\/]/.test(value) && !/\.\w+$/.test(value)) {
    const icon = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value)
      ? normalizeProjectIcon({ kind: "emoji", emoji: value })
      : undefined;
    if (!icon) throw new Error(`"${raw}" is not an icon: use auto, none, one emoji, or an image path`);
    return { kind: "set", icon };
  }
  const path = value.replace(/\\/g, "/");
  if (path.split("/").includes("..")) throw new Error("the icon path must not contain ..");
  const bases = roots.map((root) => ({ root, base: root.replace(/\\/g, "/").replace(/\/+$/, "") }));
  if (path.startsWith("/") || /^[a-z]:/i.test(path)) {
    const inside = bases.filter(({ base }) => path.startsWith(`${base}/`));
    if (!inside.length) throw new Error(`${raw} is outside the project's folders`);
    return inside.map(({ root }) => ({ root, path }));
  }
  const rel = path.replace(/^(\.\/)+/, "");
  return bases.map(({ root, base }) => ({ root, path: `${base}/${rel}` }));
}

export interface EditDeps {
  projects: () => readonly Project[];
  /** Read a file under `root`, which may belong to a closed project. */
  readFile: (root: string, path: string, maxBytes: number) => Promise<Uint8Array>;
  /** Persist one project's change onto the latest state; rejects if not saved. */
  save: (id: string, change: (p: Project) => Project) => Promise<void>;
}

export async function editProjects(raw: unknown, deps: EditDeps): Promise<ChangeResult[]> {
  // Every name is resolved before anything changes, so a typo costs nothing
  // and a rename early in the list cannot strand a later entry.
  const edits = parseEdits(raw).map((edit) => ({ edit, id: findProject(deps.projects(), edit.project).id }));
  const results: ChangeResult[] = [];
  for (const { edit, id } of edits) {
    const change = [edit.name && `renamed to "${edit.name}"`, edit.icon && `icon: ${edit.icon}`]
      .filter(Boolean)
      .join(", ");
    try {
      const project = deps.projects().find((p) => p.id === id);
      if (!project) throw new Error("the project is gone");
      if (project.readOnly) throw new Error("this shared project is read-only");
      const name = edit.name;
      if (name) {
        if (name.length > MAX_NAME_CHARS) throw new Error(`the name is over ${MAX_NAME_CHARS} characters`);
        // Projects are addressed by name everywhere the companion reaches.
        if (deps.projects().some((p) => p.id !== id && p.name.trim().toLowerCase() === name.toLowerCase())) {
          throw new Error(`another project is already called "${name}"`);
        }
      }
      let icon: ProjectIcon | undefined;
      if (edit.icon) {
        const wanted = parseIcon(edit.icon, project.components.map((c) => c.path));
        if (Array.isArray(wanted)) icon = await loadIcon(wanted, edit.icon, deps);
        else if (wanted.kind === "set") icon = wanted.icon;
      }
      await deps.save(id, (p) => {
        const next = { ...p };
        if (name) next.name = name;
        if (edit.icon) {
          if (icon) next.icon = icon;
          else delete next.icon;
        }
        return next;
      });
      results.push({ project: name ?? project.name, change, done: true });
    } catch (e) {
      results.push({ project: edit.project, change, done: false, error: message(e) });
    }
  }
  return results;
}

/** Kept inline rather than as a path: a full-size logo is over the limit a tab
 *  reads from disk, and a closed project's folders cannot be read at all. */
async function loadIcon(
  files: IconFile[],
  asked: string,
  deps: EditDeps,
): Promise<ProjectIcon> {
  let failure: unknown;
  for (const { root, path } of files) {
    let bytes: Uint8Array;
    try {
      bytes = await deps.readFile(root, path, MAX_ICON_SOURCE_BYTES);
    } catch (e) {
      failure = e;
      continue;
    }
    return iconFromPickedFile(new Blob([bytes as BlobPart]));
  }
  throw new Error(`couldn't read ${asked}: ${message(failure ?? "the project has no folders")}`);
}

const ORGANIZE_KEYS = ["open", "hibernate", "close", "pin", "unpin", "order"] as const;

export function parseOrganize(raw: unknown): OrganizeRequest {
  const v = (raw ?? {}) as Record<string, unknown>;
  const out = {} as OrganizeRequest;
  for (const key of ORGANIZE_KEYS) {
    const list = v[key] ?? [];
    if (!Array.isArray(list) || list.some((n) => typeof n !== "string" || !n.trim())) {
      throw new Error(`${key} must be a list of project names`);
    }
    out[key] = list as string[];
  }
  if (ORGANIZE_KEYS.every((key) => out[key].length === 0)) {
    throw new Error(`nothing to do: give at least one of ${ORGANIZE_KEYS.join(", ")}`);
  }
  return out;
}

/** The named tabs first, in the order given; the rest keep their places after. */
export function orderTabs(openIds: readonly string[], wanted: readonly string[]): string[] {
  const first = [...new Set(wanted)].filter((id) => openIds.includes(id));
  return [...first, ...openIds.filter((id) => !first.includes(id))];
}

export interface OrganizeDeps {
  projects: () => readonly Project[];
  openIds: () => readonly string[];
  isHibernating: (id: string) => boolean;
  /** Open, or wake, without taking the user's screen. */
  open: (id: string) => Promise<void>;
  /** Resolves once the project is asleep; rejects if it stayed open. */
  hibernate: (id: string) => Promise<void>;
  close: (id: string) => Promise<void>;
  save: (id: string, change: (p: Project) => Project) => Promise<void>;
  setOrder: (openIds: string[]) => void;
}

export async function organizeProjects(raw: unknown, deps: OrganizeDeps): Promise<ChangeResult[]> {
  const req = parseOrganize(raw);
  const ids = (names: string[]) => [...new Set(names.map((n) => findProject(deps.projects(), n).id))];
  const plan = {
    open: ids(req.open),
    hibernate: ids(req.hibernate),
    close: ids(req.close),
    pin: ids(req.pin),
    unpin: ids(req.unpin),
    order: ids(req.order),
  };
  const states = [...plan.open, ...plan.hibernate, ...plan.close];
  if (new Set(states).size !== states.length) {
    throw new Error("a project can only be in one of open, hibernate and close");
  }
  if (plan.pin.some((id) => plan.unpin.includes(id))) {
    throw new Error("a project cannot be in both pin and unpin");
  }

  const results: ChangeResult[] = [];
  const nameOf = (id: string) => deps.projects().find((p) => p.id === id)?.name ?? id;
  const each = async (list: string[], change: string, run: (id: string) => Promise<void>) => {
    for (const id of list) {
      try {
        await run(id);
        results.push({ project: nameOf(id), change, done: true });
      } catch (e) {
        results.push({ project: nameOf(id), change, done: false, error: message(e) });
      }
    }
  };
  const setPinned = (pinned: boolean) => (id: string) =>
    deps.save(id, (p) => ({ ...p, pinned: pinned || undefined }));

  await each(plan.open, "open", deps.open);
  await each(plan.hibernate, "hibernate", async (id) => {
    if (deps.isHibernating(id)) return;
    if (!deps.openIds().includes(id)) throw new Error("it is closed; only an open project can hibernate");
    await deps.hibernate(id);
  });
  await each(plan.close, "close", async (id) => {
    if (deps.openIds().includes(id)) await deps.close(id);
  });
  await each(plan.pin, "pin", setPinned(true));
  await each(plan.unpin, "unpin", setPinned(false));
  if (plan.order.length) {
    deps.setOrder(orderTabs(deps.openIds(), plan.order));
    await each(plan.order, "order", async (id) => {
      if (!deps.openIds().includes(id)) throw new Error("it has no tab to move; open it first");
    });
  }
  return results;
}
