import type { RequestWithRawBody } from './body-parsers'
import { createHmac } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { verifyWebhookSignature } from '../modules/payments/gateways/intram-client'
import { apiBodyParser } from './body-parsers'

const SECRET = 'whsec_test_secret'

/** What INTRAM's delivery worker sends: JSON.stringify of the payload, signed over `${timestamp}.${raw}`. */
function intramDelivery(payload: unknown) {
  const raw = JSON.stringify(payload)
  const timestamp = new Date().toISOString()
  const signature = `sha256=${createHmac('sha256', SECRET).update(`${timestamp}.${raw}`).digest('hex')}`
  return { raw, timestamp, signature }
}

function appWithParser() {
  const app = express()
  app.use(apiBodyParser('/api'))
  app.post('/api/payments/webhook/intram', (req, res) => {
    const raw = (req as unknown as RequestWithRawBody).rawBody?.toString('utf8') ?? ''
    res.json({
      raw,
      parsed: req.body,
      valid: verifyWebhookSignature({
        rawBody: raw,
        signature: req.header('x-intram-signature'),
        timestamp: req.header('x-intram-timestamp'),
        secret: SECRET,
      }),
    })
  })
  app.post('/api/orders', (req, res) => {
    res.json({ hasRaw: Boolean((req as unknown as RequestWithRawBody).rawBody), parsed: req.body })
  })
  return app
}

describe('apiBodyParser', () => {
  it('keeps the exact bytes of an INTRAM webhook, so its signature verifies', async () => {
    const delivery = intramDelivery({ event: 'payment_request.paid', data: { reference: 'ABC123', status: 'completed' } })
    const response = await request(appWithParser())
      .post('/api/payments/webhook/intram')
      .set('Content-Type', 'application/json')
      .set('X-Intram-Signature', delivery.signature)
      .set('X-Intram-Timestamp', delivery.timestamp)
      .send(delivery.raw)
    expect(response.body.raw).toBe(delivery.raw)
    expect(response.body.parsed.data.reference).toBe('ABC123')
    expect(response.body.valid).toBe(true)
  })

  it('still refuses a body altered in transit', async () => {
    const delivery = intramDelivery({ event: 'payment_request.paid', data: { reference: 'ABC123' } })
    const response = await request(appWithParser())
      .post('/api/payments/webhook/intram')
      .set('Content-Type', 'application/json')
      .set('X-Intram-Signature', delivery.signature)
      .set('X-Intram-Timestamp', delivery.timestamp)
      .send(delivery.raw.replace('ABC123', 'XYZ999'))
    expect(response.body.valid).toBe(false)
  })

  it('parses ordinary routes without keeping a raw copy', async () => {
    const response = await request(appWithParser())
      .post('/api/orders')
      .set('Content-Type', 'application/json')
      .send({ a: 1 })
    expect(response.body).toEqual({ hasRaw: false, parsed: { a: 1 } })
  })
})
