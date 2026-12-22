export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const badRequest = (message, details) => new HttpError(400, 'BAD_REQUEST', message, details);
export const forbidden = (message = 'You do not have permission to do that.') => new HttpError(403, 'FORBIDDEN', message);
export const notFound = (what = 'Record') => new HttpError(404, 'NOT_FOUND', `${what} not found.`);
export const conflict = (code, message, details) => new HttpError(409, code, message, details);

export function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const details = r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    throw new HttpError(400, 'VALIDATION', details.map((d) => `${d.field || 'input'}: ${d.message}`).join('; '), details);
  }
  return r.data;
}

// Log without request bodies or error messages, which can contain personal data.
export function logError(context, err) {
  const frames = String(err?.stack || '').split('\n').filter((l) => l.trim().startsWith('at ')).slice(0, 6).join('\n');
  console.error(`[error] ${context} ${err?.name || 'Error'} ${err?.code || ''}\n${frames}`);
}
