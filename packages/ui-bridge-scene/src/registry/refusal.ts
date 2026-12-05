/**
 * The typed refusal every scene action throws.
 *
 * A component-action handler can report `success: false` only by throwing, so
 * a refusal is an Error. It carries its machine-readable `code` (and any
 * fields) the way core's `readHandlerErrorEnvelope` reads a handler's typed
 * throw. Core hoists that `code` onto the component-action response (top-level
 * `code`, and `failureDetails.context` with the fields) on every transport, so
 * a caller matches the code, never the message. The message is prose for a
 * human and carries no code prefix.
 */
export class SceneActionRefusal extends Error {
  readonly code: string;

  constructor(code: string, message: string, fields: Record<string, unknown> = {}) {
    super(message);
    this.name = 'SceneActionRefusal';
    this.code = code;
    Object.assign(this, fields);
  }
}

/** A finite number, or a refusal naming the parameter. */
export function finiteParam(params: unknown, name: string): number {
  const value = (params as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SceneActionRefusal('invalid_params', `"${name}" must be a finite number`, {
      param: name,
    });
  }
  return value;
}

/** A `[x, y, z]` of finite numbers, or a refusal naming the parameter. */
export function vec3Param(params: unknown, name: string): [number, number, number] {
  const value = (params as Record<string, unknown> | undefined)?.[name];
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((n) => typeof n === 'number' && Number.isFinite(n))
  ) {
    throw new SceneActionRefusal('invalid_params', `"${name}" must be [x, y, z] finite numbers`, {
      param: name,
    });
  }
  return [value[0], value[1], value[2]];
}
