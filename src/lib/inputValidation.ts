export const MAX_INPUT_LENGTHS = {
  id: 200,
  name: 300,
  description: 5_000,
  email: 320,
  location: 500,
} as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string) {
  return EMAIL_PATTERN.test(value);
}
