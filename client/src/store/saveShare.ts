/** After a successful save, start the share flow only when the toggle is on. */
export function shouldOpenShareAfterSave(sessionSaved: boolean, shareEnabled: boolean): boolean {
  return sessionSaved && shareEnabled;
}
