import { Controller, Get } from '@nestjs/common'
import { publicRates } from '../currency/fx-math'
import { PlatformSettingsService } from './platform-settings.service'

/** Settings the apps need before sign-in or at checkout; nothing sensitive here. */
@Controller('settings')
export class PublicSettingsController {
  constructor(private readonly platformSettings: PlatformSettingsService) {}

  @Get('public')
  async getPublic() {
    const cashOnDeliveryMaxAmount = await this.platformSettings.getCashOnDeliveryMaxAmount()
    const courierMaxDebt = await this.platformSettings.getCourierMaxDebt()
    const bannerOffers = await this.platformSettings.getBannerOffers()
    // The apps hide the assistant's entry point when it is closed: a button
    // that answers "indisponible" is worse than no button.
    const assistantEnabled = await this.platformSettings.getAssistantEnabled()
    // Her name and her face travel with the switch: the apps write her name
    // into their own labels, and a null portrait means the one they ship.
    const assistant = await this.platformSettings.getAssistantIdentity()
    // The apps hide every family wallet entry while it is closed.
    const familyWalletEnabled = await this.platformSettings.getFamilyWalletEnabled()
    // Same for the terroir space abroad (011).
    const terroirExportEnabled = await this.platformSettings.getTerroirExportEnabled()
    // The courier app shows the buyer wait countdown with it (012).
    const { waitMinutes: buyerWaitMinutes } = await this.platformSettings.getBuyerUnreachablePolicy()
    // Effective rates (margin included) for prices shown in EUR, USD or CAD.
    // Computed here rather than through ExchangeRatesService: the currency
    // module depends on this one, not the other way round.
    const currencies = publicRates(
      await this.platformSettings.getExchangeRates(),
      await this.platformSettings.getFxMarginBps(),
    )
    return {
      cashOnDeliveryMaxAmount,
      courierMaxDebt,
      bannerOffers,
      assistantEnabled,
      assistantName: assistant.name,
      assistantAvatarUrl: assistant.avatarUrl,
      familyWalletEnabled,
      terroirExportEnabled,
      buyerWaitMinutes,
      currencies,
    }
  }
}
