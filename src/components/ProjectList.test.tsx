// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { ProjectList, ProjectListContext, type ProjectListData } from "./ProjectList";
import type { Project } from "../projects";

const project = (id: string, name: string): Project => ({ id, name, components: [] });

const data = (over: Partial<ProjectListData> = {}): ProjectListData => ({
  projects: [project("a", "eagle"), project("b", "reprodutor")],
  openIds: ["a"],
  activeId: "a",
  hibernated: {},
  icons: {},
  pendingCount: (p) => (p.id === "b" ? 2 : 0),
  onOpen: vi.fn(),
  onEdit: vi.fn(),
  onNew: vi.fn(),
  onHibernate: vi.fn(),
  onTogglePin: vi.fn(),
  onClose: vi.fn(),
  onRequestDelete: vi.fn(),
  ...over,
});

describe("ProjectList", () => {
  it("lists every registered project, marks the current one and switches on click", () => {
    const value = data();
    const { getByText } = render(
      <ProjectListContext.Provider value={value}>
        <ProjectList />
      </ProjectListContext.Provider>,
    );
    const eagle = getByText("eagle").closest("button")!;
    const other = getByText("reprodutor").closest("button")!;
    expect(eagle.getAttribute("aria-current")).toBe("true");
    expect(other.getAttribute("aria-current")).toBeNull();
    expect(other.textContent).toContain("2");
    fireEvent.click(other);
    expect(value.onOpen).toHaveBeenCalledWith("b");
  });

  it("places hibernating projects in a collapsed section and opens them on selection", () => {
    const value = data({ hibernated: { b: {} } });
    const { getByText } = render(
      <ProjectListContext.Provider value={value}>
        <ProjectList />
      </ProjectListContext.Provider>,
    );
    const summary = getByText("Hibernating projects (1)").closest("summary")!;
    const group = summary.closest("details")!;
    const awake = getByText("eagle");
    const asleep = getByText("reprodutor").closest("button")!;

    expect(group.open).toBe(false);
    expect(group.contains(awake)).toBe(false);
    expect(group.contains(asleep)).toBe(true);
    expect(asleep.querySelector(".project-list-pending")).toBeNull();

    fireEvent.click(summary);
    expect(group.open).toBe(true);
    fireEvent.click(asleep);
    expect(value.onOpen).toHaveBeenCalledWith("b");
  });

  it("opens the project's menu on right click, fitted to its state", () => {
    const value = data({
      projects: [project("a", "eagle"), project("b", "reprodutor"), project("c", "sleepy")],
      openIds: ["a", "c"],
      hibernated: { c: {} },
    });
    const { getByText, queryByText } = render(
      <ProjectListContext.Provider value={value}>
        <ProjectList />
      </ProjectListContext.Provider>,
    );

    fireEvent.contextMenu(getByText("eagle"));
    expect(queryByText("Open project")).toBeNull();
    fireEvent.click(getByText("Hibernate project"));
    expect(value.onHibernate).toHaveBeenCalledWith("a");
    expect(queryByText("Hibernate project")).toBeNull();

    // Closed: nothing to hibernate or close, but it can be removed.
    fireEvent.contextMenu(getByText("reprodutor"));
    expect(queryByText("Hibernate project")).toBeNull();
    expect(queryByText("Close project")).toBeNull();
    fireEvent.click(getByText("Delete project…"));
    expect(value.onRequestDelete).toHaveBeenCalledWith(value.projects[1]);

    fireEvent.contextMenu(getByText("sleepy"));
    fireEvent.click(getByText("Wake project"));
    expect(value.onOpen).toHaveBeenCalledWith("c");
  });

  it("closes the menu when the active project changes", () => {
    const list = (value: ProjectListData) => (
      <ProjectListContext.Provider value={value}>
        <ProjectList />
      </ProjectListContext.Provider>
    );
    const { getByText, queryByText, rerender } = render(list(data()));
    fireEvent.contextMenu(getByText("eagle"));
    expect(queryByText("Delete project…")).not.toBeNull();
    rerender(list(data({ activeId: "b" })));
    expect(queryByText("Delete project…")).toBeNull();
  });
});
