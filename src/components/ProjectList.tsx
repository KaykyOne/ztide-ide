// The column between the rail and the side panel: every registered project,
// one click to switch. It sits inside each ProjectView but its data comes from
// App through context, so a badge moving re-renders this list and not the view.
import { createContext, useContext, useEffect } from "react";
import { createPortal } from "react-dom";
import type { Project } from "../projects";
import { tabIconFor } from "../projectIcon";
import { ChevronIcon, FrostIcon, PlusIcon, SettingsIcon } from "./icons";
import { ContextMenu, useContextMenu } from "./ContextMenu";
import { projectMenuItems, type ProjectMenuActions } from "./projectMenu";
import { ProjectTabIcon } from "./TitleBar";
import { Button } from "./ui";

export const PROJECT_LIST_W = 190;

export interface ProjectListData extends ProjectMenuActions {
  projects: Project[];
  openIds: string[];
  activeId: string | null;
  hibernated: Readonly<Record<string, unknown>>;
  icons: Readonly<Record<string, string>>;
  pendingCount: (project: Project) => number;
  onNew: () => void;
}

export const ProjectListContext = createContext<ProjectListData | null>(null);

export function ProjectList() {
  const data = useContext(ProjectListContext);
  const menu = useContextMenu();
  // The menu lives on the body, so hiding this list's view does not hide it:
  // switching projects by keyboard has to close it.
  const activeId = data?.activeId;
  const closeMenu = menu.close;
  useEffect(() => closeMenu(), [activeId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  const awakeProjects = data.projects.filter((project) => !(project.id in data.hibernated));
  const sleepingProjects = data.projects.filter((project) => project.id in data.hibernated);
  const renderProject = (p: Project) => {
    const active = p.id === data.activeId;
    const asleep = p.id in data.hibernated;
    const open = data.openIds.includes(p.id) && !asleep;
    const pending = asleep ? 0 : data.pendingCount(p);
    return (
      <div
        key={p.id}
        className={`project-list-row${active ? " is-active" : ""}${open ? " is-open" : ""}`}
        onContextMenu={(e) =>
          menu.open(e, projectMenuItems(p, { open: data.openIds.includes(p.id), asleep }, data))
        }
      >
        <button
          type="button"
          className="project-list-open"
          aria-current={active ? "true" : undefined}
          title={p.components.map((c) => c.path).join("\n")}
          onClick={() => data.onOpen(p.id)}
        >
          {tabIconFor(p.icon, data.icons[p.id]) ? (
            <ProjectTabIcon icon={p.icon} loaded={data.icons[p.id]} />
          ) : (
            <span className="project-tab-icon project-list-letter" aria-hidden>
              {p.name.trim().charAt(0).toUpperCase()}
            </span>
          )}
          <span className="project-list-name">{p.name}</span>
          {pending > 0 && (
            <span className="project-list-pending" title="Waiting on you">{pending}</span>
          )}
        </button>
        <Button
          icon
          size="sm"
          variant="ghost"
          className="project-list-edit"
          title={`Edit ${p.name}`}
          onClick={() => data.onEdit(p)}
        >
          <SettingsIcon size={13} />
        </Button>
      </div>
    );
  };
  return (
    <nav className="project-list" style={{ width: PROJECT_LIST_W }} aria-label="Projects">
      <div className="side-panel-head">
        <span>Projects</span>
        <span className="side-head-actions">
          <Button icon size="sm" variant="ghost" title="New project" onClick={data.onNew}>
            <PlusIcon size={14} />
          </Button>
        </span>
      </div>
      <div className="project-list-rows">
        {awakeProjects.map(renderProject)}
        {sleepingProjects.length > 0 && (
          <details className="project-list-hibernation">
            <summary className="project-list-open">
              <FrostIcon size={12} />
              <span className="project-list-name">Hibernating projects ({sleepingProjects.length})</span>
              <ChevronIcon size={12} className="chevron-down" />
            </summary>
            {sleepingProjects.map(renderProject)}
          </details>
        )}
      </div>
      {/* On the body: the list scrolls and clips, and is narrower than the menu. */}
      {menu.menu &&
        createPortal(
          <ContextMenu
            x={menu.menu.x}
            y={menu.menu.y}
            items={menu.menu.items}
            onClose={menu.close}
          />,
          document.body,
        )}
    </nav>
  );
}
