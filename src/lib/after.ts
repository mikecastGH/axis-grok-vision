export async function scheduleAfter(task: () => Promise<void>): Promise<void> {
  if (process.env.INLINE_TASKS === "1") {
    await task();
    return;
  }
  const { after } = await import("next/server");
  after(() => task());
}
