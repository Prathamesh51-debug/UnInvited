export interface TaskLocation {
  tasksPath: string;
  taskId: string;
}

export function locateTask(
  event: unknown,
  env: Record<string, string | undefined>,
  readSpecs: () => Array<{ tasksPath: string; text: string }>,
): TaskLocation | undefined;
