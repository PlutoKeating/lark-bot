import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { log } from '../core/logger.js';
import { distinctPath, shortPath } from '../card/kit.js';

/** A project owns one group; the group never moves to another directory. */
export interface Project {
  chatId: string;
  name: string;
  cwd: string;
  /** People known to be in the group, first of all who opened it. */
  members: string[];
  lastOpened: number;
}

export interface KnownProject {
  name: string;
  cwd: string;
}

interface WorkspaceData {
  projects: Record<string, Project>;
}

export class WorkspaceStore {
  private data: WorkspaceData = { projects: {} };
  private saving: Promise<void> = Promise.resolve();
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.path, 'utf8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceData>;
      this.data = { projects: parsed.projects ?? {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }

  cwdFor(scopeId: string): string | undefined {
    return this.projectOf(scopeId)?.cwd;
  }

  /** The project of a group, also for the scopes of its topics and members. */
  projectOf(scopeId: string): Project | undefined {
    return this.data.projects[scopeId.split(':', 1)[0]!];
  }

  projectIn(cwd: string): Project | undefined {
    return Object.values(this.data.projects).find((project) => project.cwd === cwd);
  }

  hasProjects(): boolean {
    return Object.keys(this.data.projects).length > 0;
  }

  /** Whether another directory has a group of this name. */
  nameTaken(name: string, cwd: string): boolean {
    return Object.values(this.data.projects).some((project) => project.name === name && project.cwd !== cwd);
  }

  bindProject(project: Project): void {
    this.data.projects[project.chatId] = project;
    this.schedulePersist();
  }

  /** Someone who speaks in the group is in it. */
  joinProject(chatId: string, person: string): void {
    const project = this.data.projects[chatId];
    if (!project || project.members.includes(person)) return;
    this.bindProject({ ...project, members: [...project.members, person] });
  }

  setMembers(chatId: string, people: readonly string[]): void {
    const project = this.data.projects[chatId];
    if (!project) return;
    // Known people keep their place: the first one is asked to let others in.
    const members = [...new Set([...project.members.filter((person) => people.includes(person)), ...people])];
    if (members.join() !== project.members.join()) this.bindProject({ ...project, members });
  }

  projectsOf(person: string): Project[] {
    return Object.values(this.data.projects).filter(({ members }) => members.includes(person));
  }

  /** Its group is gone. Sessions and files stay. */
  unbindProject(chatId: string): void {
    delete this.data.projects[chatId];
    this.schedulePersist();
  }

  /** Every project opened so far, latest first, under names that tell them apart. */
  knownProjects(): KnownProject[] {
    const projects = Object.values(this.data.projects).sort((a, b) => b.lastOpened - a.lastOpened);
    return projects.map(({ name, cwd }) => ({
      name: projects.filter((other) => other.name === name).length > 1
        ? distinctPath(cwd, (candidate) => projects.some((other) =>
            other.cwd !== cwd && shortPath(other.cwd, candidate.split('/').length) === candidate))
        : name,
      cwd,
    }));
  }

  async flush(): Promise<void> {
    await this.saving;
  }

  private schedulePersist(): void {
    const snapshot: WorkspaceData = { projects: { ...this.data.projects } };
    this.saving = this.saving
      .then(async () => {
        await writeFileAtomic(this.path, `${JSON.stringify(snapshot, null, 2)}\n`, {
          mode: 0o600,
        });
      })
      .catch((error: unknown) => {
        log.fail('workspace', error, { step: 'persist' });
      });
  }
}
