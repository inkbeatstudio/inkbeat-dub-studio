// Undo/redo with transaction boundaries. The project document is small (no
// PCM), so snapshot-based history is simple and robust. Consecutive edits with
// the same coalesce key (e.g. a fader drag) merge into one undo step.
import type { Project } from './model';

export interface HistoryEntry { label: string; before: Project; key?: string; at: number }

export class History {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  constructor(public project: Project, private limit = 200) {}

  /** Apply a mutation to a draft copy; commits only if mutate does not throw. */
  apply(label: string, mutate: (draft: Project) => void, coalesceKey?: string): Project {
    const before = this.project;
    const draft = structuredClone(before);
    mutate(draft);
    draft.modifiedAt = new Date().toISOString();
    const top = this.undoStack[this.undoStack.length - 1];
    const now = Date.now();
    if (coalesceKey && top && top.key === coalesceKey && now - top.at < 1500) {
      top.at = now; // keep original `before`
    } else {
      this.undoStack.push({ label, before, key: coalesceKey, at: now });
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.redoStack = [];
    this.project = draft;
    return draft;
  }
  /** Replace without history (e.g. load). */
  reset(p: Project) { this.project = p; this.undoStack = []; this.redoStack = []; }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get undoLabel() { return this.undoStack[this.undoStack.length - 1]?.label; }
  get redoLabel() { return this.redoStack[this.redoStack.length - 1]?.label; }
  undo(): Project | null {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.redoStack.push({ label: e.label, before: this.project, at: Date.now() });
    this.project = e.before;
    return this.project;
  }
  redo(): Project | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.undoStack.push({ label: e.label, before: this.project, at: Date.now() });
    this.project = e.before;
    return this.project;
  }
}
