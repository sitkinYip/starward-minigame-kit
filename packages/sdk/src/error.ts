export class StarwardGameError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'StarwardGameError'
  }
}
