import type { Buffer } from 'node:buffer'
import type { IncomingMessage } from 'node:http'
import * as express from 'express'

/** A request whose exact received bytes are kept, for signature checks. */
export type RequestWithRawBody = IncomingMessage & { rawBody?: Buffer }

/**
 * Routes whose sender signs the exact bytes it sends. Nest's `@RawBody()`
 * reads `req.rawBody`, which Nest only fills with its own body parser; ours
 * is disabled (`bodyParser: false`), so these routes keep a copy here. Without
 * it the INTRAM signature was computed over an empty body and every webhook
 * was refused with 400.
 */
const SIGNED_JSON_ROUTES = ['/payments/webhook/intram']

function keepRawBody(req: IncomingMessage, _res: unknown, buffer: Buffer): void {
  (req as RequestWithRawBody).rawBody = buffer
}

/**
 * The API's body parsing, in front of every route: Better Auth reads its own
 * bodies, Stripe gets the bare bytes, signed JSON webhooks get the parsed body
 * plus `rawBody`, everything else plain JSON.
 */
export function apiBodyParser(prefix: string): express.RequestHandler {
  const json = express.json()
  const signedJson = express.json({ verify: keepRawBody })
  const raw = express.raw({ type: 'application/json' })
  return (req, res, next) => {
    if (req.originalUrl.startsWith(`${prefix}/auth`)) {
      next()
      return
    }
    if (req.originalUrl.startsWith(`${prefix}/payments/webhook/stripe`)) {
      raw(req, res, next)
      return
    }
    if (SIGNED_JSON_ROUTES.some(route => req.originalUrl.startsWith(`${prefix}${route}`))) {
      signedJson(req, res, next)
      return
    }
    json(req, res, next)
  }
}
