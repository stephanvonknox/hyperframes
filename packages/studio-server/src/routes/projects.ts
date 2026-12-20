import type { Hono } from "hono";
import type { StudioApiAdapter } from "../types.js";
import { isPrivateProjectPath, walkDirAsync } from "../helpers/safePath.js";
import { isCompositionPath } from "../helpers/hfIdPersist.js";
import { runOffThread } from "../helpers/subCompositionBuild.js";
import { resolveProjectSignature } from "../helpers/projectSignature.js";

const WHOLE_SCAN_LIMIT_MS = 30_000;
const PAGE_IN_PROGRESS_GRACE_MS = 5_000;

type OneReadingOfAProject = Promise<{ files: string[]; compositions: string[] | undefined }>;

async function scan(projectDir: string): OneReadingOfAProject {
  const files = (await walkDirAsync(projectDir)).filter((file) => !isPrivateProjectPath(file));
  const htmlFiles = files.filter(isCompositionPath);
  if (htmlFiles.length === 0) return { files, compositions: [] };
  const job = {
    kind: "compositions" as const,
    projectDir,
    files: htmlFiles,
    keptBackForPageInProgressMs: PAGE_IN_PROGRESS_GRACE_MS,
  };
  const deadline = performance.now() + WHOLE_SCAN_LIMIT_MS + PAGE_IN_PROGRESS_GRACE_MS;
  const listing = `[hyperframes] listing ${projectDir}: the compositions are left out of this answer,`;
  try {
    const { compositions, unchecked } = await runOffThread(job, deadline, projectDir);
    if (unchecked === 0) return { files, compositions };
    console.warn(`${listing} ${unchecked} of ${htmlFiles.length} HTML files were not read in time`);
  } catch (error) {
    console.warn(`${listing} the scan did not end:`, error);
  }
  return { files, compositions: undefined };
}

const scans = new Map<string, { last: OneReadingOfAProject; waiting?: OneReadingOfAProject }>();

/** A project folder has one scan with the worker and at most one waiting behind it. Every listing that arrives
 * meanwhile shares the waiting one and its answer: one fresh directory walk and its compositions. */
function listingOf(projectDir: string): OneReadingOfAProject {
  const now = scans.get(projectDir);
  if (now?.waiting) return now.waiting;
  const start = (): OneReadingOfAProject => {
    const answer = scan(projectDir).finally(() => {
      if (scans.get(projectDir)?.last === answer) scans.delete(projectDir);
    });
    scans.set(projectDir, { last: answer });
    return answer;
  };
  if (!now) return start();
  const waiting = now.last.then(() => start());
  now.waiting = waiting;
  return waiting;
}

export function registerProjectRoutes(api: Hono, adapter: StudioApiAdapter): void {
  // List all projects
  api.get("/projects", async (c) => {
    const projects = await adapter.listProjects();
    return c.json({ projects });
  });

  // Host adapters own the project root and enforce path containment. The API validates
  // names and delegates filesystem changes so browser input never becomes a path.
  const validProjectId = (id: string) =>
    id.length > 0 &&
    id !== "." &&
    id !== ".." &&
    !id.includes("/") &&
    !id.includes("\\") &&
    !Array.from(id).some((char) => char.charCodeAt(0) < 32);

  api.post("/projects", async (c) => {
    if (!adapter.createProject) return c.json({ error: "project management unavailable" }, 501);
    const body: unknown = await c.req.json().catch(() => null);
    const id = body && typeof body === "object" ? Reflect.get(body, "id") : null;
    if (typeof id !== "string" || !validProjectId(id))
      return c.json({ error: "invalid project name" }, 400);
    try {
      const project = await adapter.createProject(id);
      return c.json({ project }, 201);
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : "could not create project" },
        400,
      );
    }
  });

  api.patch("/projects/:id", async (c) => {
    if (!adapter.renameProject) return c.json({ error: "project management unavailable" }, 501);
    const body: unknown = await c.req.json().catch(() => null);
    const nextId = body && typeof body === "object" ? Reflect.get(body, "id") : null;
    if (typeof nextId !== "string" || !validProjectId(nextId))
      return c.json({ error: "invalid project name" }, 400);
    try {
      const project = await adapter.renameProject(c.req.param("id"), nextId);
      return c.json({ project });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : "could not rename project" },
        400,
      );
    }
  });

  api.delete("/projects/:id", async (c) => {
    if (!adapter.deleteProject) return c.json({ error: "project management unavailable" }, 501);
    try {
      await adapter.deleteProject(c.req.param("id"));
      return c.json({ ok: true });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : "could not delete project" },
        400,
      );
    }
  });

  // Resolve session to project (multi-project mode)
  api.get("/resolve-session/:sessionId", async (c) => {
    if (!adapter.resolveSession) {
      return c.json({ error: "not available" }, 404);
    }
    const { sessionId } = c.req.param();
    const result = await adapter.resolveSession(sessionId);
    if (!result) return c.json({ error: "Session not found" }, 404);
    return c.json(result);
  });

  // Current content signature for a project: a cheap poll target for clients that refresh when files change on disk.
  api.get("/projects/:id/signature", async (c) => {
    const project = await adapter.resolveProject(c.req.param("id"));
    if (!project) return c.json({ error: "not found" }, 404);
    return c.json({ signature: await resolveProjectSignature(adapter, project.dir) });
  });

  // Project file tree
  api.get("/projects/:id", async (c) => {
    const project = await adapter.resolveProject(c.req.param("id"));
    if (!project) return c.json({ error: "not found" }, 404);
    const { files, compositions } = await listingOf(project.dir);
    return c.json({ id: project.id, dir: project.dir, title: project.title, files, compositions });
  });
}
