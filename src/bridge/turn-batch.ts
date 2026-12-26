/** What one turn takes from the messages that waited together, and what goes back into the queue for the next. */
export function turnBatch<T extends { messageId: string; workspaceCwd: string }>(
  batch: readonly [T, ...T[]],
  /** Reported on by itself, as a task from JellIt is, so that nothing may share its turn. */
  alone: (messageId: string) => boolean,
): { selected: T[]; deferred: T[] } {
  const [first] = batch;
  // Each message keeps the project it was written in.
  const joins = (message: T): boolean => message === first
    || (message.workspaceCwd === first.workspaceCwd && !alone(first.messageId) && !alone(message.messageId));
  return { selected: batch.filter(joins), deferred: batch.filter((message) => !joins(message)) };
}
