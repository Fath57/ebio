import type { LoggedInBetterAuthSession } from '../../config/better-auth.config'
import type { DeliveryAudience } from './deliveries.mapper'
import type { Delivery } from './entities/delivery.entity'
import { TypedBody } from '@lonestone/nzoth/server'
import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common'
import { z } from 'zod'
import { CanRead, CanUpdate } from '../../common/decorators/check-permissions.decorator'
import { CaslGuard } from '../../common/guards/casl.guard'
import { readPageWindow } from '../../common/page-window'
import { Session } from '../auth/auth.decorator'
import { AuthGuard } from '../auth/auth.guard'
import {
  completeDeliverySchema,
  disputeParcelReturnSchema,
  failDeliverySchema,
  rateCourierSchema,
  tipCourierSchema,
  transitionSchema,
} from './contracts/delivery.contract'
import { CourierFeedbackService } from './courier-feedback.service'
import { DeliveriesMapper } from './deliveries.mapper'
import { DeliveriesService } from './deliveries.service'

@Controller('deliveries')
@UseGuards(AuthGuard)
export class DeliveriesController {
  constructor(
    private readonly deliveriesService: DeliveriesService,
    private readonly feedbackService: CourierFeedbackService,
  ) {}

  @Get('offers')
  @UseGuards(CaslGuard)
  @CanRead('Delivery')
  async offers(@Session() session: LoggedInBetterAuthSession) {
    const rows = await this.deliveriesService.getOffers(session.user.id)
    return rows.map(DeliveriesMapper.toOffer)
  }

  @Get('mine')
  @UseGuards(CaslGuard)
  @CanRead('Delivery')
  async mine(
    @Session() session: LoggedInBetterAuthSession,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const filter = status === 'active' || status === 'done' ? status : undefined
    const deliveries = await this.deliveriesService.getMine(session.user.id, filter, readPageWindow(page, limit))
    const responses = []
    for (const delivery of deliveries) {
      const events = await this.deliveriesService.getEvents(delivery.id)
      const rating = await this.feedbackService.findRating(delivery.id)
      const group = await this.deliveriesService.getGroupView(delivery)
      responses.push(DeliveriesMapper.toResponse(delivery, 'courier', events, rating, null, group))
    }
    return responses
  }

  @Get('by-order/:orderId')
  @UseGuards(CaslGuard)
  @CanRead('Delivery')
  async byOrder(
    @Session() session: LoggedInBetterAuthSession,
    @Param('orderId') orderId: string,
  ) {
    const { delivery, audience } = await this.deliveriesService.getByOrderForRequester(orderId, session.user.id)
    return this.respond(delivery, audience, true)
  }

  @Get(':id')
  @UseGuards(CaslGuard)
  @CanRead('Delivery')
  async byId(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
  ) {
    const { delivery, audience } = await this.deliveriesService.getForRequester(id, session.user.id)
    return this.respond(delivery, audience, true)
  }

  @Post(':id/accept')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async accept(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
  ) {
    const delivery = await this.deliveriesService.accept(id, session.user.id)
    return this.respond(delivery, 'courier')
  }

  /** Targeted offer refused: the next ranked courier is asked right away. */
  @Post(':id/decline')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async decline(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
  ) {
    await this.deliveriesService.decline(id, session.user.id)
    return { declined: true }
  }

  @Post(':id/pickup')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async pickup(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(transitionSchema) body: z.infer<typeof transitionSchema>,
  ) {
    // `collect` falls back on the former pickup for a lone delivery, and holds
    // the run mechanics for the others.
    const delivery = await this.deliveriesService.collect(id, session.user.id, body.occurredAt)
    return this.respond(delivery, 'courier')
  }

  @Post(':id/start')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async start(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(transitionSchema) body: z.infer<typeof transitionSchema>,
  ) {
    const delivery = await this.deliveriesService.start(id, session.user.id, body.occurredAt)
    return this.respond(delivery, 'courier')
  }

  @Post(':id/complete')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async complete(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(completeDeliverySchema) body: z.infer<typeof completeDeliverySchema>,
  ) {
    const delivery = await this.deliveriesService.complete(id, session.user.id, body)
    return this.respond(delivery, 'courier')
  }

  @Post(':id/fail')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async fail(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(failDeliverySchema) body: z.infer<typeof failDeliverySchema>,
  ) {
    const delivery = await this.deliveriesService.fail(id, session.user.id, body)
    return this.respond(delivery, 'courier')
  }

  /** Buyer-unreachable procedure (012): the call is journaled even when it fails. */
  @Post(':id/call-attempt')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async callAttempt(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(transitionSchema) body: z.infer<typeof transitionSchema>,
  ) {
    const delivery = await this.deliveriesService.recordCallAttempt(id, session.user.id, body.occurredAt)
    return this.respond(delivery, 'courier')
  }

  /** « Client introuvable »: the buyer is alerted and the wait starts. */
  @Post(':id/buyer-unreachable')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async buyerUnreachable(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(transitionSchema) body: z.infer<typeof transitionSchema>,
  ) {
    const delivery = await this.deliveriesService.startBuyerWait(id, session.user.id, body.occurredAt)
    return this.respond(delivery, 'courier')
  }

  /** End of the wait: closed as unreachable, the courier is paid. */
  @Post(':id/close-unreachable')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async closeUnreachable(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
  ) {
    const delivery = await this.deliveriesService.closeUnreachable(id, session.user.id)
    return this.respond(delivery, 'courier')
  }

  /** The shop got the parcel back: the goods advanced by the courier go back to them. */
  @Post(':id/parcel-returned')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async parcelReturned(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
  ) {
    const delivery = await this.deliveriesService.confirmParcelReturned(id, session.user.id)
    return this.respond(delivery, 'supplier')
  }

  @Post(':id/parcel-dispute')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async parcelDispute(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(disputeParcelReturnSchema) body: z.infer<typeof disputeParcelReturnSchema>,
  ) {
    const delivery = await this.deliveriesService.disputeParcelReturn(id, session.user.id, body.comment)
    return this.respond(delivery, 'supplier')
  }

  @Post(':id/rebroadcast')
  @UseGuards(CaslGuard)
  @CanUpdate('Delivery')
  async rebroadcast(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
  ) {
    const delivery = await this.deliveriesService.rebroadcast(id, session.user.id)
    return this.respond(delivery, 'supplier')
  }

  /** Buyer feedback: rating of the courier once the run is delivered. */
  @Post(':id/rate')
  @UseGuards(CaslGuard)
  @CanRead('Delivery')
  async rate(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(rateCourierSchema) body: z.infer<typeof rateCourierSchema>,
  ) {
    const rating = await this.feedbackService.rate(id, session.user.id, body)
    return { rating: rating.rating, comment: rating.comment ?? null, createdAt: rating.createdAt.toISOString() }
  }

  /** Buyer feedback: tip paid from the personal wallet to the courier. */
  @Post(':id/tip')
  @UseGuards(CaslGuard)
  @CanRead('Delivery')
  async tip(
    @Session() session: LoggedInBetterAuthSession,
    @Param('id') id: string,
    @TypedBody(tipCourierSchema) body: z.infer<typeof tipCourierSchema>,
  ) {
    return this.feedbackService.tip(id, session.user.id, body)
  }

  /** Events, the travelling group, and for detail reads the rating and the run. */
  private async respond(delivery: Delivery, audience: DeliveryAudience, detailed = false) {
    const events = await this.deliveriesService.getEvents(delivery.id)
    const group = await this.deliveriesService.getGroupView(delivery)
    if (!detailed) {
      return DeliveriesMapper.toResponse(delivery, audience, events, null, null, group)
    }
    const rating = await this.feedbackService.findRating(delivery.id)
    const run = await this.deliveriesService.runSummaryFor(delivery)
    return DeliveriesMapper.toResponse(delivery, audience, events, rating, run, group)
  }
}
