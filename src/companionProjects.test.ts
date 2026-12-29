import { describe, expect, it } from "vitest";
import {
  editProjects,
  orderTabs,
  organizeProjects,
  parseIcon,
  type EditDeps,
  type OrganizeDeps,
} from "./companionProjects";
import type { Project } from "./projects";

const project = (id: string, over: Partial<Project> = {}): Project =>
  ({ id, name: id, components: [{ id: `${id}-c`, label: id, path: `/dev/${id}` }], ...over }) as Project;

const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');

function editor(start: Project[], files: Record<string, Uint8Array> = {}) {
  let projects = start;
  const reads: string[] = [];
  const deps: EditDeps = {
    projects: () => projects,
    readFile: async (_root, path) => {
      reads.push(path);
      if (!files[path]) throw new Error("no such file");
      return files[path];
    },
    save: async (id, change) => {
      projects = projects.map((p) => (p.id === id ? change(p) : p));
    },
  };
  return { deps, reads, get: (id: string) => projects.find((p) => p.id === id)! };
}

describe("editing projects", () => {
  it("sets a logo, an emoji and a name in one request", async () => {
    const e = editor([project("acme"), project("beta"), project("gamma")], { "/dev/acme/public/logo.svg": SVG });
    const results = await editProjects(
      [
        { project: "ACME", icon: "public/logo.svg" },
        { project: "beta", icon: "🚀" },
        { project: "gamma", name: "Gamma 2" },
      ],
      e.deps,
    );
    expect(results.every((r) => r.done)).toBe(true);
    expect(e.get("acme").icon).toMatchObject({ kind: "image" });
    expect(e.get("beta").icon).toEqual({ kind: "emoji", emoji: "🚀" });
    expect(e.get("gamma").name).toBe("Gamma 2");
  });

  it("goes back to the detected icon with auto", async () => {
    const e = editor([project("acme", { icon: { kind: "emoji", emoji: "🔥" } })]);
    await editProjects([{ project: "acme", icon: "auto" }], e.deps);
    expect(e.get("acme")).not.toHaveProperty("icon");
  });

  it("changes nothing when any project name is unknown", async () => {
    const e = editor([project("acme")]);
    await expect(
      editProjects([{ project: "acme", name: "New" }, { project: "nope", name: "X" }], e.deps),
    ).rejects.toThrow('no project called "nope"');
    expect(e.get("acme").name).toBe("acme");
  });

  it("reports a failed one and still does the others", async () => {
    const e = editor([project("acme"), project("beta")]);
    const results = await editProjects(
      [{ project: "acme", icon: "public/missing.png" }, { project: "beta", icon: "none" }],
      e.deps,
    );
    expect(results.map((r) => r.done)).toEqual([false, true]);
    expect(results[0].error).toContain("no such file");
    expect(e.get("acme").icon).toBeUndefined();
  });

  it("refuses a name another project already has", async () => {
    const e = editor([project("acme"), project("beta")]);
    const [r] = await editProjects([{ project: "acme", name: "Beta" }], e.deps);
    expect(r).toMatchObject({ done: false });
  });

  it("never reads outside the project", async () => {
    const e = editor([project("acme")]);
    const results = await editProjects(
      ["/etc/logo.png", "../beta/logo.png", "/dev/acme-other/logo.png"].map((icon) => ({ project: "acme", icon })),
      e.deps,
    );
    expect(results.some((r) => r.done)).toBe(false);
    expect(e.reads).toEqual([]);
  });

  it("does not take a word for an emoji", () => {
    expect(() => parseIcon("rocket", ["/dev/acme"])).toThrow("is not an icon");
  });
});

function organizer(start: Project[], open: string[], asleep: string[] = []) {
  let projects = start;
  let openIds = open;
  const sleeping = new Set(asleep);
  const calls: string[] = [];
  const deps: OrganizeDeps = {
    projects: () => projects,
    openIds: () => openIds,
    isHibernating: (id) => sleeping.has(id),
    open: async (id) => {
      calls.push(`open ${id}`);
      sleeping.delete(id);
      if (!openIds.includes(id)) openIds = [...openIds, id];
    },
    hibernate: async (id) => {
      calls.push(`hibernate ${id}`);
      sleeping.add(id);
    },
    close: async (id) => {
      calls.push(`close ${id}`);
      openIds = openIds.filter((x) => x !== id);
    },
    save: async (id, change) => {
      projects = projects.map((p) => (p.id === id ? change(p) : p));
    },
    setOrder: (ids) => {
      openIds = ids;
    },
  };
  return { deps, calls, open: () => openIds, get: (id: string) => projects.find((p) => p.id === id)! };
}

describe("organizing projects", () => {
  const all = () => [project("a"), project("b"), project("c"), project("d")];

  it("does a whole tidy-up in one request", async () => {
    const o = organizer(all(), ["a", "b", "c"]);
    const results = await organizeProjects(
      { open: ["d"], hibernate: ["a"], close: ["b"], pin: ["c"], order: ["d", "c"] },
      o.deps,
    );
    expect(results.every((r) => r.done)).toBe(true);
    expect(o.calls).toEqual(["open d", "hibernate a", "close b"]);
    expect(o.get("c").pinned).toBe(true);
    expect(o.open()).toEqual(["d", "c", "a"]);
  });

  it("says a closed project cannot hibernate, and leaves a sleeping one alone", async () => {
    const o = organizer(all(), ["a"], ["a"]);
    const results = await organizeProjects({ hibernate: ["a", "b"] }, o.deps);
    expect(results.map((r) => r.done)).toEqual([true, false]);
    expect(o.calls).toEqual([]);
  });

  it("refuses contradictory, unknown and empty requests before touching anything", async () => {
    const o = organizer(all(), ["a"]);
    await expect(organizeProjects({ close: ["a"], hibernate: ["a"] }, o.deps)).rejects.toThrow("only be in one");
    await expect(organizeProjects({ close: ["a", "zzz"] }, o.deps)).rejects.toThrow("no project called");
    await expect(organizeProjects({}, o.deps)).rejects.toThrow("nothing to do");
    expect(o.calls).toEqual([]);
  });

  it("keeps unnamed tabs after the named ones", () => {
    expect(orderTabs(["a", "b", "c"], ["c", "a", "c", "x"])).toEqual(["c", "a", "b"]);
  });
});
