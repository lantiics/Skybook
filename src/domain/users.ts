import {
  BadRequestError,
  ForbiddenError,
  LockedError,
  NotFoundError,
  ReservedError,
  UnauthorizedError,
  UnavailableError,
} from "../errors.ts";

import { RequestContext } from "../types/context.ts";
import {
  revokeAllSessions,
  createSession,
  getSessionUser,
} from "./sessions.ts";
import {
  signupEnabled,
  loginEnabled,
  signupInvitationRequired,
} from "./service-settings.ts";
import { READER, WRITER } from "../db.ts";
import { Session, User } from "../types/entities";
import {
  generateRecoveryCodes,
  passwordIsSafe,
  recoveryCodeValid,
  verifyTotp,
} from "./auth.ts";
import { encryptedSecret, decryptedSecret } from "./encryption.ts";
import { config } from "../config.ts";
import { hashIp } from "./ip.ts";
import { randomBytes } from "node:crypto";
import { assertInvitationValid } from "./invitations.ts";

export const userUUID = async (
  name: User["name"],
): Promise<User["identifier"]> => {
  const [user] =
    await READER`SELECT identifier FROM users WHERE name = ${name}`;
  if (!user.identifier) {
    throw new NotFoundError(
      "No UUID could be found for the specified username",
    );
  }
  return user.identifier;
};

const allowedRegex = /^[A-Za-z0-9_-]+$/;
export const assertUserNameAllowed = async (name: string): Promise<boolean> => {
  if (!name.match(allowedRegex)) {
    throw new UnauthorizedError("Filtered username");
  }
  const usernameIsReserved = (
    await READER`SELECT EXISTS(SELECT 1 FROM reserved_usernames WHERE username = ${name})`
  )[0].exists;
  if (usernameIsReserved) {
    throw new ReservedError("Username is reserved");
  }
  if (
    name.length > config.skybook.username_max_length ||
    name.length < config.skybook.username_min_length
  )
    throw new BadRequestError(
      "Specified username is not permitted by length limitations",
    );

  return true;
};
export const createUser = async (
  name: string,
  password: string,
  ip: string,
  remember: boolean = false,
  invite?: string,
  DB = WRITER,
): Promise<string> => {
  if (!(await signupEnabled())) {
    throw new UnavailableError(
      "Attempted to sign up while signing up is disabled",
    );
  }
  await assertUserNameAllowed(name);
  if (password.length < 8) {
    throw new ForbiddenError("Password is too short");
  }
  const inviteRequired = await signupInvitationRequired();
  if (inviteRequired) {
    if (!invite) throw new UnauthorizedError("No invitation provided");
    await assertInvitationValid(invite);
  }

  password = await Bun.password.hash(password);
  const userIdentifier = crypto.randomUUID();
  const user = await DB.begin(async (tx) => {
    const [user] =
      await tx`INSERT INTO users (name, identifier, password_hash, ip_hash ${inviteRequired ? tx`, invited_by` : tx``}) VALUES (${name},${userIdentifier},${password},${hashIp(ip)}${inviteRequired ? tx`, ${(await tx`SELECT created_by FROM invitations WHERE token=${new Bun.CryptoHasher("sha256", process.env.INVITATION_HASH_SECRET).update(invite!).digest("base64")}`)[0].created_by}` : tx``}) RETURNING name`;

    await tx`INSERT INTO instances (name, user_identifier) VALUES (${name}, ${userIdentifier})`;

    return user;
  });

  const token = await createSession(name, remember, DB);
  return token;
};

let DUMMY_PASSWORD_HASH: string;
(async () => {
  DUMMY_PASSWORD_HASH = await Bun.password.hash(
    randomBytes(32).toString("hex"),
  );
})();
export const userPasswordIsValid = async (
  identifier: User["identifier"],
  password: string,
): Promise<boolean> => {
  const [userEntry] =
    await READER`SELECT name, identifier, password_hash FROM users WHERE identifier = ${identifier}`;
  if (!userEntry) throw new NotFoundError("User not found");
  if (await Bun.password.verify(password, (userEntry as User).password_hash))
    return true;
  else return false;
};
export const loginUser = async (
  name: User["name"],
  password: string,
  remember: boolean = false,
  mfaCredential?: string,
): Promise<string> => {
  if (!(await loginEnabled())) {
    throw new UnavailableError(
      "Attempted to log in while logging in is globally disabled",
    );
  }
  const userEntry = (
    await READER`SELECT name, identifier, mfa_enabled, totp_secret, can_login, password_hash, mfa_recovery FROM users WHERE name = ${name}`
  )[0] as Pick<
    User,
    | "name"
    | "identifier"
    | "totp_secret"
    | "can_login"
    | "password_hash"
    | "mfa_recovery"
    | "mfa_enabled"
  >;

  if (!userEntry) {
    await Bun.password.verify(password, DUMMY_PASSWORD_HASH);
  }
  const validPassword = userEntry
    ? await Bun.password.verify(password, (userEntry as User).password_hash)
    : false;
  if (!userEntry || !validPassword) {
    throw new UnauthorizedError(
      "Attempted to log in as a user with invalid credentials",
    );
  }
  const identifier = userEntry.identifier;
  if (!userEntry.can_login) {
    throw new LockedError("Attempted to log in as a user with login disabled");
  }
  if (userEntry.mfa_enabled) {
    if (!mfaCredential) {
      throw new UnauthorizedError("No MFA credential provided");
    }
    if (/^[0-9]{6}$/.test(mfaCredential)) {
      if (!process.env.TOTP_SECRET_KEY)
        throw new Error(
          "TOTP secret key unavailable, unable to authenticate user",
        );
      if (
        !(await verifyTotp(
          decryptedSecret(
            userEntry.totp_secret!,
            userEntry.identifier,
            process.env.TOTP_SECRET_KEY,
          ),
          mfaCredential,
          userEntry.identifier,
        ))
      )
        throw new UnauthorizedError("Invalid one-time password provided");
    } else {
      if (
        !(await recoveryCodeValid(
          userEntry.identifier,
          mfaCredential,
          userEntry.mfa_recovery!,
        ))
      ) {
        throw new UnauthorizedError("Provided MFA Recovery code is invalid");
      }
    }
  }
  if (await userIsPendingDeletion(identifier))
    await cancelUserDeletion(identifier);

  return await createSession(name, remember);
};

export const userTotpData = async (
  identifier: User["identifier"],
): Promise<{
  secret: string;
  recovery: string[];
}> => {
  const [{ totp_secret: secret, mfa_recovery: recovery }] =
    await READER`SELECT totp_secret, mfa_recovery FROM users WHERE identifier = ${identifier}`;
  return { secret, recovery } as { secret: string; recovery: string[] };
};

const updateUserLastSeenTime = async (
  identifier: User["identifier"],
): Promise<void> => {
  await WRITER`UPDATE users SET last_seen = now() WHERE identifier = ${identifier}`;
};
export const authenticateUser = async (
  token: Session["token"],
): Promise<RequestContext["user"]> => {
  if (!(await loginEnabled())) {
    throw new UnavailableError(
      "Attempted to login while logging in is disabled",
    );
  }
  const user = await getSessionUser(token);
  if (user) {
    await updateUserLastSeenTime(user.identifier);
    return user;
  } else {
    throw new UnauthorizedError("Provided session token does not exist.");
  }
};

export const initUserMfa = async (
  identifier: User["identifier"],
  secret: string,
  recoveryCodes: string[],
): Promise<void> => {
  if (!process.env.TOTP_SECRET_KEY)
    throw new Error(
      "TOTP secret key unavailable, unable to initialize user MFA",
    );
  await WRITER`UPDATE users SET totp_secret=${encryptedSecret(secret, identifier, process.env.TOTP_SECRET_KEY)}, mfa_recovery=${WRITER.array(recoveryCodes, "TEXT")} WHERE identifier = ${identifier}`;
};

export const regenerateRecoveryCodes = async (
  identifier: User["identifier"],
  password: string,
): Promise<string[]> => {
  const [userData] =
    await READER`SELECT password_hash, mfa_enabled, identifier FROM users WHERE identifier = ${identifier}`;

  if (!userData.identifier)
    throw new NotFoundError("Specified identifier is not linked to a user");
  if (!(await userPasswordIsValid(identifier, password)))
    throw new UnauthorizedError("Invalid password specified");
  if (!userData.mfa_enabled)
    throw new UnauthorizedError(
      "Cannot regenerate recovery codes for a user with MFA disabled",
    );
  const [codes, hashedCodes] = generateRecoveryCodes();
  await WRITER`UPDATE users SET mfa_recovery = ${WRITER.array(hashedCodes, "TEXT")} WHERE identifier = ${identifier}`;
  return codes;
};

export const enableUserMfa = async (
  identifier: User["identifier"],
): Promise<void> => {
  const [userEntry] =
    await READER`SELECT name, identifier, mfa_enabled FROM users WHERE identifier=${identifier}`;
  if (!userEntry) throw new NotFoundError("User not found");

  if (userEntry.mfa_enabled)
    throw new BadRequestError("MFA Is already enabled for this user!");
  await WRITER`UPDATE users SET mfa_enabled = true WHERE identifier = ${identifier}`;
  await revokeAllSessions(identifier);
  return;
};

export const disableUserMfa = async (
  identifier: User["identifier"],
): Promise<void> => {
  await WRITER`UPDATE users SET totp_secret = NULL, mfa_recovery = NULL, mfa_enabled = FALSE WHERE identifier = ${identifier}`;
  return;
};

export const changeUserPassword = async (
  identifier: User["identifier"],
  oldPassword: string,
  newPassword: string,
  otp?: string,
): Promise<void> => {
  const userEntry = (
    await READER`SELECT name, identifier, totp_secret, can_change_password, password_hash FROM users WHERE identifier = ${identifier}`
  )[0] as Pick<
    User,
    | "name"
    | "identifier"
    | "totp_secret"
    | "can_change_password"
    | "password_hash"
  >;
  if (
    !userEntry.can_change_password ||
    !(await Bun.password.verify(oldPassword, userEntry.password_hash)) ||
    !passwordIsSafe(newPassword)
  ) {
    throw new UnauthorizedError(
      "Attempted to change password with either invalid former password, password changing disabled, or unsafe new password",
    );
  }
  if (userEntry.totp_secret) {
    if (!otp || !(await verifyTotp(userEntry.totp_secret, otp))) {
      throw new UnauthorizedError(
        "Invalid one time password provided while attempting to change password",
      );
    }
  }
  const newPasswordHash = await Bun.password.hash(newPassword);
  await WRITER.begin(async (tx) => {
    await tx`UPDATE users SET password_hash = ${newPasswordHash} WHERE identifier = ${identifier}`;
    await revokeAllSessions(identifier, tx);
  });
};
export const resetUserPassword = async (
  identifier: User["identifier"],
): Promise<string> => {
  const password = btoa(crypto.getRandomValues(new BigUint64Array(2)).join());

  await WRITER.begin(async (tx) => {
    await tx`UPDATE users SET password_hash = ${await Bun.password.hash(password)} WHERE identifier = ${identifier}`;
    await revokeAllSessions(identifier, tx);
  });
  return password;
};

export const userIsPendingDeletion = async (
  identifier: User["identifier"],
): Promise<Boolean> => {
  return (
    await READER`SELECT pending_deletion FROM users WHERE identifier = ${identifier}`
  )[0].pending_deletion;
};

export const deleteUser = async (
  identifier: User["identifier"],
): Promise<void> => {
  await WRITER.begin(async (tx) => {
    await tx`UPDATE users SET pending_deletion = true, delete_at = (now() + INTERVAL '7 days') WHERE identifier = ${identifier}`;
    await revokeAllSessions(identifier, tx);
  });
};

export const cancelUserDeletion = async (
  identifier: User["identifier"],
): Promise<void> => {
  await WRITER`UPDATE users SET pending_deletion = false, delete_at = null WHERE identifier = ${identifier}`;
};

export const userCanBeBlocked = async (
  uuid: User["identifier"],
): Promise<boolean> => {
  const [res] =
    await READER`SELECT can_be_blocked FROM users WHERE identifier = ${uuid}`;
  if (!res) {
    throw new NotFoundError("Specified user does not exist");
  }
  return res.can_be_blocked;
};
export const userCanPost = async (
  uuid: User["identifier"],
): Promise<boolean> => {
  return (await READER`SELECT can_post FROM users WHERE identifier=${uuid}`)[0]
    .can_post;
};
