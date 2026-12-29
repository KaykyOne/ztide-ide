import { describe, expect, it } from "vitest";
import { withoutProject, type Project } from "./projects";

const projects: Project[] = ["a", "b", "c"].map((id) => ({ id, name: id, components: [] }));

describe("withoutProject", () => {
  it("removes the project, its tab and the selection together", () => {
    const next = withoutProject({ projects, openIds: ["a", "b"], activeId: "b" }, "b");
    expect(next.projects.map((p) => p.id)).toEqual(["a", "c"]);
    expect(next.openIds).toEqual(["a"]);
    expect(next.activeId).toBe("a");
  });

  it("keeps the selection when another project is removed", () => {
    const next = withoutProject({ projects, openIds: ["a", "b"], activeId: "a" }, "c");
    expect(next.openIds).toEqual(["a", "b"]);
    expect(next.activeId).toBe("a");
  });

  it("leaves nothing selected when the last open project goes", () => {
    expect(withoutProject({ projects, openIds: ["a"], activeId: "a" }, "a").activeId).toBeNull();
  });
});
