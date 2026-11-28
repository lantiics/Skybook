interface User {
  name: string;
  identifier: string;
  mfaEnabled: boolean;
  can_create_invitations: boolean;
}

interface BaseRequestContext {
  readonly instance: string;
  readonly elevated: boolean; // Guestbook administrators
  readonly identifier?: string;
  readonly token?: string;
  readonly ip: string;
}

// enables typescript to parse authenticated as true when user property exists and vice versa
export type RequestContext =
  | (BaseRequestContext & { readonly authenticated: true; readonly user: User })
  | (BaseRequestContext & {
      readonly authenticated: false;
      readonly user?: never;
    });
