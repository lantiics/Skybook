import { Router, Request, Response } from "express";
import { config } from "../config.ts";

import { changeUserPassword, createUser, loginUser } from "../domain/users.ts";
import { getSessionUser, revokeSession } from "../domain/sessions.ts";
import { errorStatus, ForbiddenError, UnauthorizedError } from "../errors.ts";
import { assertCaptchaTokenValid } from "../domain/captcha.ts";
import { newInvitation } from "../domain/invitations.ts";
import { authenticate } from "../middleware/authenticate.ts";
import rateLimit from "express-rate-limit";

const router = Router();
export const users = router;
const authLimiter = rateLimit({
  windowMs: config.rate_limits.auth_window_ms,
  limit: config.rate_limits.auth_limit,
});

router.post("/signup", authLimiter, async (req: Request, res: Response) => {
  try {
    await assertCaptchaTokenValid(req.body[config.captcha.token_property_name]);
    if (!req.ip) {
      throw new ForbiddenError("");
    }

    req.body.username = req.body.username.toLowerCase();

    const sessionKey = await createUser(
      req.body.username,
      req.body.password,
      req.ip,
      req.body.remember,
      req.body?.invitation,
    );
    res.cookie("session", sessionKey, {
      signed: true,
      httpOnly: true,
      secure: config.is_production,
      ...(req.body.remember
        ? { maxAge: config.sessions.expiry_days * 24 * 60 * 60 * 1000 }
        : {}),
      sameSite: "strict",
      domain: config.skybook.domain,
    });

    return res
      .status(201)
      .setHeader(
        "goto",
        config.skybook.subdomain_vanity
          ? `http://${req.body.username}.${config.skybook.domain}`
          : `/${req.body.username}`,
      )
      .send();
  } catch (e) {
    return res.sendStatus(errorStatus(e, false));
  }
});

router.post("/login", authLimiter, async (req: Request, res: Response) => {
  try {
    await assertCaptchaTokenValid(req.body[config.captcha.token_property_name]);
    req.body.username = req.body.username.toLowerCase();
    const sessionKey = await loginUser(
      req.body.username,
      req.body.password,
      req.body.remember,
      req.body.otp ?? undefined,
    );
    res.cookie("session", sessionKey, {
      signed: true,
      httpOnly: true,
      secure: config.is_production,
      ...(req.body.remember
        ? { maxAge: config.sessions.expiry_days * 24 * 60 * 60 * 1000 }
        : {}),
      sameSite: "strict",
      domain: config.skybook.domain,
    });
    return res
      .status(200)
      .setHeader(
        "goto",
        config.skybook.subdomain_vanity
          ? `http://${req.body.username}.${config.skybook.domain}`
          : `/${req.body.username}`,
      )
      .send();
  } catch (e) {
    return res.sendStatus(errorStatus(e, false));
  }
});

router.post("/logout", async (req: Request, res: Response) => {
  const sessionKey = req.signedCookies.session;
  if (!sessionKey) {
    return res.sendStatus(400);
  }
  await revokeSession(sessionKey);
  res.clearCookie("session", {
    domain: config.skybook.domain,
  });
  return res.sendStatus(200);
});

router.post(
  "/password",
  authenticate,
  authLimiter,
  async (req: Request, res: Response) => {
    try {
      if (!req.ctx.authenticated) return res.sendStatus(401);
      const sessionKey = req.signedCookies.session;
      if (!sessionKey) {
        return res.sendStatus(401);
      }
      const userIdentifier = (await getSessionUser(sessionKey))?.identifier;
      if (!userIdentifier) {
        throw new UnauthorizedError(
          "Provided session key is not linked to a user",
        );
      }
      const { oldPassword, newPassword, otp } = req.body;

      await changeUserPassword(userIdentifier, oldPassword, newPassword, otp);
      res.clearCookie("session", {
        domain: config.skybook.domain,
      });
      const encodedPopupText = btoa("Password changed");
      return res.redirect("/login#pup:" + encodedPopupText);
    } catch (e) {
      const encodedPopupText = btoa("Failed to change password");
      return res.redirect("/account#pup:" + encodedPopupText);
    }
  },
);
router.post(
  "/invitation",
  authenticate,
  authLimiter,
  async (req: Request, res: Response) => {
    try {
      if (!req.ctx.authenticated)
        throw new UnauthorizedError(
          "Authentication is required for invitation creation",
        );
      const invitation = await newInvitation(req.ctx.user.identifier);
      return res.status(201).send(invitation);
    } catch (e) {
      return res.sendStatus(errorStatus(e, false));
    }
  },
);
