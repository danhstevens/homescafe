export class RentCastError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}
