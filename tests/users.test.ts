import { test, expect, describe, afterAll, onTestFinished } from "bun:test";
import { baseTOTPUser, baseUser, ctx, harnessedUser } from "./harness";
import { createUser, loginUser, regenerateRecoveryCodes } from "@/domain/users";
import { NotFoundError, UnauthorizedError, UnavailableError } from "@/errors";
import { withLoginDisabled, withSignupDisabled } from "./skybook.test";
import { generateOTP } from "root/src/domain/auth";
import { WRITER } from "root/src/db";
import { newInvitation } from "root/src/domain/invitations";

test("Trying to sign up with signup disabled fails", async () => {
  await expect(
    withSignupDisabled(
      async () =>
        await createUser(
          harnessedUser(),
          "123123123123",
          "skybook-harness-ip-signupdisabledtest",
        ),
    ),
  ).rejects.toThrow(UnavailableError);
});

test("Trying to log in with login disabled fails", async () => {
  await expect(
    withLoginDisabled(
      async () => await loginUser(baseUser.name, baseUser.password),
    ),
  ).rejects.toThrow(UnavailableError);
});

describe("TOTP", async () => {
  test("Logging in with invalid OTP fails", async () => {
    await expect(
      loginUser(baseTOTPUser.name, baseTOTPUser.password, false, "123123"),
    ).rejects.toThrow(UnauthorizedError);
  });
  test("Logging in with valid OTP succeeds", async () => {
    await expect(
      loginUser(
        baseTOTPUser.name,
        baseTOTPUser.password,
        false,
        await generateOTP(baseTOTPUser.mfa.secret),
      ),
    ).resolves.toBeTypeOf("string");
  });
  test("Logging in with valid MFA code after already having consumed a valid MFA code succeeds", async () => {
    onTestFinished(async () => {
      baseTOTPUser.mfa.codes = await regenerateRecoveryCodes(
        baseTOTPUser.identifier,
        baseTOTPUser.password,
      );
    });
    await expect(
      loginUser(
        baseTOTPUser.name,
        baseTOTPUser.password,
        false,
        baseTOTPUser.mfa.codes![0],
      ),
    ).resolves.toBeString();
    await expect(
      loginUser(
        baseTOTPUser.name,
        baseTOTPUser.password,
        false,
        baseTOTPUser.mfa.codes![1],
      ),
    ).resolves.toBeString();
  });
});

const hashedInvitation = (token: string) => {
  return new Bun.CryptoHasher("sha256", process.env.INVITATION_HASH_SECRET)
    .update(token)
    .digest("base64");
};
describe("Signup with invitations enabled", async () => {
  await WRITER`UPDATE service_settings SET value=true WHERE name='signup_requires_invitation'`;
  const code = await newInvitation(ctx.authorized.user!.identifier);

  test("Signing up with invitation required and no invitation code specified is rejected", async () => {
    await expect(
      createUser(harnessedUser(), crypto.randomUUID(), crypto.randomUUID()),
    ).rejects.toThrow(UnauthorizedError);
  });
  test("Signing up with a valid invitation code succeeds and increments invitation uses count", async () => {
    await expect(
      createUser(
        harnessedUser(),
        crypto.randomUUID(),
        crypto.randomUUID(),
        false,
        code,
      ),
    ).resolves.toBeString();
    const [{ uses: uses }] =
      await WRITER`SELECT uses FROM invitations WHERE token=${hashedInvitation(code)}`;
    expect(uses).toBe(1);
  });
  test("Signing up with invitations at use limit rejects", async () => {
    await WRITER`UPDATE invitations SET uses=3 WHERE token=${hashedInvitation(code)}`;
    await expect(
      createUser(
        harnessedUser(),
        crypto.randomUUID(),
        crypto.randomUUID(),
        false,
        code,
      ),
    ).rejects.toThrow(UnauthorizedError);
  });

  afterAll(async () => {
    await WRITER`UPDATE service_settings SET value=false WHERE name='signup_requires_invitation'`;
  });
});
