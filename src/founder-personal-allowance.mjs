// An optional private server binding grants only personal-cap exemption.
// Accept a single canonical immutable account UUID, never an email or client input.
export function founderAllowanceAccount(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
    ? value
    : null;
}
