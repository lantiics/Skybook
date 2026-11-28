import { Request, Response, Router } from "express";
import { setupTwoFactor } from "../domain/auth";
import { initUserMfa, regenerateRecoveryCodes } from "../domain/users";
import { errorStatus, NotFoundError, UnauthorizedError } from "../errors";
const router = Router();

router.get("/", async (req: Request, res: Response) => {
  try {
    if (!req.ctx.authenticated)
      throw new UnauthorizedError(
        "Unable to access partial without authentication",
      );
    let partial;
    switch (req.query.t) {
      case "invsess": {
        res.locals.popupHeader = "Password confirmation";
        res.locals.desc = "This will log out all other sessions";
        res.locals.pwconfOTP = false;
        res.locals.confAction = "account/invalidate-other-sessions";
        partial = "pwconf";
        break;
      }

      default:
        throw new NotFoundError("Invalid partial");
    }
    return res.render("partials/account/" + partial);
  } catch (e) {
    return res.sendStatus(errorStatus(e, false));
  }
});

router.get("/enable-2fa", async (req: Request, res: Response) => {
  if (!req.ctx.user || req.ctx.user.mfaEnabled) {
    return res.sendStatus(400);
  }
  const { secret, uri, qrDataUrl, codes, hashedCodes } = await setupTwoFactor(
    req.ctx.user.name,
    req.ctx.user.identifier,
  );
  await initUserMfa(req.ctx.user.identifier, secret, hashedCodes);
  res.locals.ctx = req.ctx;
  res.locals.secret = secret;
  res.locals.uri = uri;
  res.locals.qr = qrDataUrl;
  res.locals.codes = codes;
  return res.render("partials/account/enable-2fa");
});
router.get("/disable-2fa", async (req: Request, res: Response) => {
  if (!req.ctx.authenticated) return res.sendStatus(401);
  res.locals.ctx = req.ctx;
  return res.render("partials/account/disable-2fa");
});

// regenerate MFA recovery codes
router.get("/regen-recovery-gate", async (req: Request, res: Response) => {
  if (!req.ctx.authenticated) return res.sendStatus(403);
  res.locals.ctx = req.ctx;
  return res.render("partials/account/regen-recovery-gate");
});

router.post("/new-recovery-codes", async (req: Request, res: Response) => {
  try {
    if (!req.ctx.user) return res.sendStatus(401);
    const codes = await regenerateRecoveryCodes(
      req.ctx.user.identifier,
      req.body.password,
    );
    res.locals.codes = codes;
    return res.render("partials/account/regen-recov-codes");
  } catch (e) {
    return res.sendStatus(errorStatus(e, false));
  }
});

router.get("/delete-account", async (req: Request, res: Response) => {
  if (!req.ctx.authenticated) return res.sendStatus(401);
  res.locals.ctx = req.ctx;
  return res.render("partials/account/delete-account");
});
export const partials = router;
