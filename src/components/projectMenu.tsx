// The right-click menu of a project, one definition for its tab in the title
// bar and its row in the project list, so the two can't offer different things.
import type { Project } from "../projects";
import type { MenuItem } from "./ContextMenu";
import { FrostIcon, PinIcon, TrashIcon } from "./icons";

export interface ProjectMenuActions {
  onOpen: (id: string) => void;
  onHibernate: (id: string) => void;
  onTogglePin: (id: string) => void;
  onEdit: (project: Project) => void;
  onClose: (id: string) => void;
  /** Asks first; removes the project from ztide, never its folders. */
  onRequestDelete: (project: Project) => void;
}

export function projectMenuItems(
  p: Project,
  { open, asleep }: { open: boolean; asleep: boolean },
  actions: ProjectMenuActions,
): MenuItem[] {
  const items: MenuItem[] = [{ label: p.name, separator: true }];
  if (asleep) {
    items.push({ label: "Wake project", icon: <FrostIcon size={12} />, onClick: () => actions.onOpen(p.id) });
  } else if (open) {
    items.push({
      label: "Hibernate project",
      icon: <FrostIcon size={12} />,
      hint: "frees its terminals",
      onClick: () => actions.onHibernate(p.id),
    });
  } else {
    items.push({ label: "Open project", icon: "↗", onClick: () => actions.onOpen(p.id) });
  }
  items.push({ separator: true });
  if (open && !asleep) {
    items.push({
      label: p.pinned ? "Unpin tab" : "Pin tab",
      icon: <PinIcon size={12} />,
      hint: p.pinned ? undefined : "stays at the front",
      onClick: () => actions.onTogglePin(p.id),
    });
  }
  items.push({ label: "Edit project…", icon: "⚙", onClick: () => actions.onEdit(p) });
  if (open) items.push({ label: "Close project", icon: "✕", onClick: () => actions.onClose(p.id) });
  items.push(
    { separator: true },
    {
      label: "Delete project…",
      icon: <TrashIcon size={12} />,
      hint: "keeps the files",
      danger: true,
      onClick: () => actions.onRequestDelete(p),
    },
  );
  return items;
}
