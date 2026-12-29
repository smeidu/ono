/** No installation or task cancellation occurs unless saving and flushing succeed.
 * The caller also uses the normal renderer unsaved-document guards before IPC.
 */
export async function restartForUpdate(steps: {
  assertReady(): void;
  confirm(): Promise<boolean>;
  checkpoint(): void;
  flush(): Promise<void>;
  stopWork(): void;
  install(): void;
}) {
  steps.assertReady();
  if (!(await steps.confirm())) return false;
  steps.assertReady();
  steps.checkpoint();
  await steps.flush();
  steps.assertReady();
  steps.stopWork();
  steps.install();
  return true;
}
