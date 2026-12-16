export type AuthUser = {
  id: string;
  username: string | null;
  email: string;
  role: 'admin';
};

export type AuthSession = {
  authenticated: boolean;
  user?: AuthUser;
  csrfToken: string;
};
