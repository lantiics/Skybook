import { beforeAll, afterAll } from "bun:test";
import { createSession } from "@domain/sessions";
import { WRITER } from "../src/db";
import { hashIp } from "@/domain/ip";

import { setupTwoFactor } from "root/src/domain/auth";
import { enableUserMfa, initUserMfa } from "root/src/domain/users";
import { RequestContext, User } from "root/src/types/context";

export const harnessedUser = () => {
  return `harness-${crypto.randomUUID().slice(0, 8)}`;
};

const createUser = async (
  name: string,
  password: string,
  ip: string,
  invite?: string,
  DB = WRITER,
): Promise<any> => {
  password = await Bun.password.hash(password);
  const identifier = crypto.randomUUID();
  const user = await DB.begin(async (tx) => {
    const [user] =
      await tx`INSERT INTO users (name, identifier, password_hash, ip_hash) VALUES (${name},${identifier},${password},${hashIp(ip)}) RETURNING name`;
    await tx`INSERT INTO instances (name, user_identifier) VALUES (${name}, ${identifier})`;

    return user;
  });

  const token = await createSession(name, false, DB);
  return { token, user, identifier };
};
export const generateUser = async () => {
  const name = harnessedUser();
  const password = crypto.randomUUID();
  const ip = `harness-${crypto.randomUUID()}`;
  const info = await createUser(name, password, ip);
  const token = info.token;
  return { name, password, ip, token, info, identifier: info!.identifier };
};
export const baseUser = await generateUser();

const btN = await generateUser();
const btuM = await setupTwoFactor(btN.name, btN.identifier);
export const baseTOTPUser = {
  ...btN,
  mfa: btuM,
};

beforeAll(async () => {
  sessionToken = baseUser.token;
  await initUserMfa(
    baseTOTPUser.identifier,
    baseTOTPUser.mfa.secret,
    baseTOTPUser.mfa.hashedCodes,
  );
  await enableUserMfa(baseTOTPUser.identifier);
});

afterAll(async () => {
  await WRITER`DELETE FROM sessions WHERE user_name LIKE 'harness-%'`;
  await WRITER`DELETE FROM users WHERE name  LIKE 'harness-%'`;
  await WRITER`DELETE FROM instances WHERE name LIKE 'harness-%'`;
  await WRITER`DELETE FROM overrides WHERE instance LIKE 'harness-%'`;
});

const baseCtx = {
  instance: baseUser.name,
  elevated: false,
  authenticated: false,
};
const userCtx: RequestContext["user"] = {
  name: baseUser.name,
  identifier: baseUser.identifier,
  mfaEnabled: false,
  can_create_invitations: true,
};
export let ctx: Record<string, RequestContext> = {
  anonymous: { ...baseCtx, ip: `${baseUser.ip}-anonIP`, authenticated: false },
  authorized: {
    ...baseCtx,
    user: userCtx,
    ip: `${baseUser.ip}-authorizedIP`,
    authenticated: true,
  },
  elevated: {
    ...baseCtx,
    user: userCtx,
    elevated: true,
    ip: `${baseUser.ip}-elevatedIP`,
    authenticated: true,
  },
};
let sessionToken;
