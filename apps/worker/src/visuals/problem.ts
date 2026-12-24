/** Why an idea cannot be shown, in plain words for the owner: never an address, never a tool's output. */
export class VisualProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VisualProblem";
  }
}
