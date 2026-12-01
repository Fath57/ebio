import type { Delivery, DeliveryFailReason, ExportHub } from '../types'
import Banknote from 'lucide-react-native/dist/esm/icons/banknote'
import HandCoins from 'lucide-react-native/dist/esm/icons/hand-coins'
import LifeBuoy from 'lucide-react-native/dist/esm/icons/life-buoy'
import MapPin from 'lucide-react-native/dist/esm/icons/map-pin'
import MessageCircle from 'lucide-react-native/dist/esm/icons/message-circle'
import Navigation from 'lucide-react-native/dist/esm/icons/navigation'
import Phone from 'lucide-react-native/dist/esm/icons/phone'
import Store from 'lucide-react-native/dist/esm/icons/store'
import Warehouse from 'lucide-react-native/dist/esm/icons/warehouse'
import { useState } from 'react'
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { colors, radius, shadows, spacing, typography } from '../../../theme/theme'
import { useTheme } from '../../../theme/theme-context'
import { formatTime, isFutureIso } from '../../../utils/format-time'
import { openWhatsApp } from '../../../utils/whatsapp'
import { openDeliveryConversation } from '../../chat/delivery-chat'
import { openSupportConversation } from '../../chat/support-chat'
import { appAlert } from '../../common/components/app-alert'
import { WhatsAppIcon } from '../../common/components/whatsapp-icon'
import { useTabBarClearance } from '../../common/hooks/use-tab-bar-clearance'
import { useValisePalette } from '../../terroir/components/valise/valise-palette'
import { useLiveLocation } from '../hooks/use-live-location'
import { BUYER_RELATED_FAIL_REASONS, COLLECTION_FAIL_LABELS, FAIL_REASON_LABELS, giftContactLine, isExportCollection } from '../types'
import { AttachedOrdersCard } from './attached-orders-card'
import { BuyerUnreachableCard } from './buyer-unreachable-card'
import { CollectionTag } from './collection-tag'
import { DeliveryItemsCard } from './delivery-items-card'

interface ActiveDeliveryScreenProps {
  delivery: Delivery
  pendingCount: number
  onTransition: (
    action: 'pickup' | 'start' | 'fail' | 'call-attempt' | 'buyer-unreachable' | 'close-unreachable',
    body?: Record<string, unknown>,
  ) => Promise<{ ok: boolean, queued: boolean, errorMessage?: string }>
  onProof: () => void
  onChanged: () => void
  /**
   * A collection reported failed goes back on offer without its courier:
   * the screen drops it at once rather than wait for the server to agree.
   */
  onReleased?: () => void
  /** Called with the buyer thread once created/fetched. */
  onOpenChat: (conversationId: string, peerName: string) => void
}

const STEPS: Array<{ status: Delivery['status'], label: string }> = [
  { status: 'ACCEPTED', label: 'Acceptée' },
  { status: 'PICKED_UP', label: 'Récupérée' },
  { status: 'IN_TRANSIT', label: 'En livraison' },
  { status: 'DELIVERED', label: 'Livrée' },
]

/** A collection has two legs only: the hub is often around the corner, « en route » is skipped. */
const COLLECTION_STEPS: Array<{ status: Delivery['status'], label: string }> = [
  { status: 'ACCEPTED', label: 'Acceptée' },
  { status: 'PICKED_UP', label: 'Récupérer chez la boutique' },
  { status: 'DELIVERED', label: 'Déposer au point eBio' },
]

/** Index of the current step; on a collection, « en route » still counts as picked up. */
function stepIndex(status: Delivery['status'], collection: boolean): number {
  if (collection) {
    const effective = status === 'IN_TRANSIT' ? 'PICKED_UP' : status
    return COLLECTION_STEPS.findIndex(step => step.status === effective)
  }
  return STEPS.findIndex(step => step.status === status)
}

/**
 * Turn-by-turn to the exact point when the buyer (or the shop) pinned one;
 * the free-text address is only the fallback, « Cotonou » is not a door.
 */
function openItinerary(address: string, position: { latitude: number, longitude: number } | null) {
  if (position) {
    const dest = `${position.latitude},${position.longitude}`
    Linking.openURL(`google.navigation:q=${dest}`).catch(() => {
      Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=driving`)
    })
    return
  }
  const encoded = encodeURIComponent(address)
  Linking.openURL(`geo:0,0?q=${encoded}`).catch(() => {
    Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encoded}`)
  })
}

function formatAmount(amount: number): string {
  return `${amount.toLocaleString('fr-FR')} FCFA`
}

function callNumber(phone: string | null) {
  if (phone) {
    Linking.openURL(`tel:${phone}`)
  }
}

// CUSTOMER_UNREACHABLE is not picked: it closes the « Client introuvable » procedure.
const FAIL_REASONS = (Object.keys(FAIL_REASON_LABELS) as DeliveryFailReason[]).filter(reason => reason !== 'CUSTOMER_UNREACHABLE')

interface HubBlockProps {
  hub: ExportHub | null
  /** The run's drop-off: the hub's address and point, as the API sets them. */
  dropoffAddress: string
  dropoffPosition: Delivery['dropoffPosition']
}

/** Where a collection ends: the eBio consolidation point, its hours and its phone. */
function HubBlock({ hub, dropoffAddress, dropoffPosition }: HubBlockProps) {
  const { semantic } = useTheme()
  const palette = useValisePalette()
  const address = hub?.address ?? dropoffAddress
  const phone = hub?.phone ?? null
  return (
    <View style={styles.addressRow}>
      <Warehouse size={18} color={palette.sky} strokeWidth={2} />
      <View style={styles.addressText}>
        <Text style={[styles.addressLabel, { color: semantic.textTertiary }]}>Dépôt au point eBio</Text>
        <Text style={[styles.addressValue, styles.hubName, { color: semantic.textPrimary }]}>{hub?.name ?? 'Point de regroupement eBio'}</Text>
        <Text style={[styles.addressValue, { color: semantic.textPrimary }]}>{address}</Text>
        {hub?.hours
          ? (
              <Text style={[styles.contactName, { color: semantic.textSecondary }]}>{`Horaires : ${hub.hours}`}</Text>
            )
          : null}
      </View>
      <View style={styles.actionColumn}>
        <Pressable
          style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
          onPress={() => openItinerary(address, dropoffPosition)}
          accessibilityRole="button"
          accessibilityLabel="Itinéraire vers le point eBio"
        >
          <Navigation size={18} color={colors.green[600]} strokeWidth={2} />
        </Pressable>
        {phone
          ? (
              <Pressable
                style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
                onPress={() => callNumber(phone)}
                accessibilityRole="button"
                accessibilityLabel={`Appeler le point eBio ${hub?.name ?? ''}`.trim()}
              >
                <Phone size={18} color={colors.green[600]} strokeWidth={2} />
              </Pressable>
            )
          : null}
      </View>
    </View>
  )
}

/** The courier's current job: itinerary, contacts and step transitions. */
export function ActiveDeliveryScreen({ delivery, pendingCount, onTransition, onProof, onChanged, onReleased, onOpenChat }: ActiveDeliveryScreenProps) {
  const { semantic } = useTheme()
  const palette = useValisePalette()
  // « La Valise du pays »: shop to eBio hub, paid by eBio, no buyer at the end.
  const collection = isExportCollection(delivery)
  const steps = collection ? COLLECTION_STEPS : STEPS
  const failLabels = collection ? COLLECTION_FAIL_LABELS : FAIL_REASON_LABELS
  const tabBarClearance = useTabBarClearance()
  const [openingChat, setOpeningChat] = useState(false)

  async function openChat(): Promise<void> {
    if (openingChat) {
      return
    }
    setOpeningChat(true)
    try {
      const conv = await openDeliveryConversation(delivery.id)
      onOpenChat(conv.conversationId, conv.peerName ?? delivery.buyerContact?.name ?? 'Client')
    }
    catch (error) {
      appAlert('Discussion indisponible', error instanceof Error ? error.message : undefined)
    }
    finally {
      setOpeningChat(false)
    }
  }
  // Live position for the buyer's tracking map, only while on the road
  useLiveLocation(
    delivery.status === 'ACCEPTED' || delivery.status === 'PICKED_UP' || delivery.status === 'IN_TRANSIT',
  )
  const [failVisible, setFailVisible] = useState(false)
  // A call made from here, maybe still in the offline queue.
  const [calledLocally, setCalledLocally] = useState(false)
  const [openingSupport, setOpeningSupport] = useState(false)

  const currentIndex = stepIndex(delivery.status, collection)
  const isCancelled = delivery.status === 'CANCELLED'
  const courierFee = delivery.courierFee ?? 0
  // The run's whole earning: the attached orders' supplements included (012).
  const totalCourierFee = delivery.totalCourierFee ?? courierFee
  const onTheWay = delivery.status === 'PICKED_UP' || delivery.status === 'IN_TRANSIT'
  // « Client absent » and « Adresse introuvable » wait for the procedure to end.
  const buyerWaitOver = Boolean(delivery.buyerWait?.waitEndsAt) && !isFutureIso(delivery.buyerWait?.waitEndsAt ?? null)
  const isCash = !collection && delivery.paymentMethod === 'CASH_ON_DELIVERY'
  // Gift delivery: the contact is the recipient, not the payer (who is often abroad).
  const giftLine = giftContactLine(delivery.buyerContact)
  const contactCallLabel = giftLine && delivery.buyerContact ? `Appeler ${delivery.buyerContact.name}` : 'Appeler le client'
  // Cash orders: eBio's share of the delivery fee is debited from the wallet.
  const cashCommission = isCash
    ? Math.max(0, (delivery.deliveryFee ?? 0) - courierFee)
    : 0

  async function runTransition(action: 'pickup' | 'start') {
    const result = await onTransition(action)
    if (result.ok) {
      onChanged()
    }
    else if (result.queued) {
      appAlert('Hors connexion', 'Votre action sera synchronisée dès le retour du réseau.')
      onChanged()
    }
    else {
      appAlert('Erreur', result.errorMessage ?? 'La mise à jour a échoué. Réessayez.')
    }
  }

  /** The call is journaled before dialling: the server needs it to alert the buyer. */
  function callBuyer(): void {
    setCalledLocally(true)
    callNumber(delivery.buyerContact?.phone ?? null)
    void onTransition('call-attempt')
  }

  async function openSupport(): Promise<void> {
    if (openingSupport) {
      return
    }
    setOpeningSupport(true)
    try {
      const conversation = await openSupportConversation()
      onOpenChat(conversation.id, 'Support eBio')
    }
    catch (error) {
      appAlert('Support indisponible', error instanceof Error ? error.message : undefined)
    }
    finally {
      setOpeningSupport(false)
    }
  }

  async function reportFail(reason: DeliveryFailReason) {
    setFailVisible(false)
    const result = await onTransition('fail', { reason })
    if (result.ok || result.queued) {
      if (collection) {
        onReleased?.()
      }
      onChanged()
    }
    else {
      appAlert('Erreur', result.errorMessage ?? 'Le signalement a échoué. Réessayez.')
    }
  }

  if (isCancelled) {
    return (
      <View style={[styles.cancelled, { backgroundColor: semantic.bgPage }]}>
        <Text style={[styles.cancelledTitle, { color: semantic.textPrimary }]}>Course annulée</Text>
        <Text style={[styles.cancelledBody, { color: semantic.textSecondary }]}>
          {`La commande ${delivery.orderNumber} a été annulée. Cette course est retirée de votre liste.`}
        </Text>
        <Pressable style={styles.primary} onPress={onChanged} accessibilityRole="button" accessibilityLabel="Revenir aux courses">
          <Text style={styles.primaryText}>Revenir aux courses</Text>
        </Pressable>
      </View>
    )
  }

  return (
    <ScrollView style={{ backgroundColor: semantic.bgPage }} contentContainerStyle={[styles.container, { paddingBottom: tabBarClearance + spacing[6] }]}>
      {pendingCount > 0
        ? (
            <View style={[styles.pendingBanner, { backgroundColor: colors.earth[50] }]}>
              <Text style={[styles.pendingText, { color: colors.earth[600] }]}>
                {`${pendingCount} action${pendingCount > 1 ? 's' : ''} en attente de synchronisation`}
              </Text>
            </View>
          )
        : null}

      <View style={[styles.card, { backgroundColor: semantic.bgCard }, shadows.sm]}>
        {collection ? <CollectionTag style={styles.collectionTag} /> : null}
        <Text style={[styles.orderNumber, { color: semantic.textTertiary }]}>{delivery.orderNumber}</Text>

        <View style={styles.stepper}>
          {steps.map((step, index) => {
            const done = index <= currentIndex
            return (
              <View key={step.status} style={styles.stepItem}>
                <View style={[styles.stepDot, { backgroundColor: done ? colors.green[400] : semantic.borderNormal }]} />
                <Text style={[styles.stepLabel, { color: done ? semantic.textPrimary : semantic.textTertiary }]}>{step.label}</Text>
              </View>
            )
          })}
        </View>

        <View style={[styles.divider, { backgroundColor: semantic.borderLight }]} />
        <View style={styles.addressRow}>
          <HandCoins size={18} color={colors.green[600]} strokeWidth={2} />
          <View style={styles.addressText}>
            <Text style={[styles.addressValue, { color: semantic.textPrimaryColor }]}>
              {`Vous gagnez ${formatAmount(totalCourierFee)}`}
            </Text>
            {cashCommission > 0
              ? (
                  <Text style={[styles.contactName, { color: semantic.textSecondary }]}>
                    {`Commission eBio de ${formatAmount(cashCommission)} prélevée sur votre portefeuille`}
                  </Text>
                )
              : null}
            {collection
              ? (
                  <Text style={[styles.contactName, { color: palette.inkSoft }]}>
                    Payée par eBio, rien à encaisser
                  </Text>
                )
              : null}
          </View>
        </View>

        {isCash
          ? (
              <View style={styles.cashCard} accessibilityRole="summary">
                <View style={styles.cashHeader}>
                  <Banknote size={18} color={colors.earth[800]} strokeWidth={2.2} />
                  <Text style={styles.cashTitle}>Espèces</Text>
                </View>
                <Text style={styles.cashLine}>
                  {`Vous payez la boutique ${formatAmount(delivery.cashToShop ?? 0)} au retrait, de votre poche`}
                </Text>
                <Text style={styles.cashLine}>
                  {`Le client vous remet ${formatAmount(delivery.cashToCollect ?? delivery.totalAmount)} en espèces à la livraison`}
                </Text>
                <Text style={styles.cashHint}>
                  Vous avancez les marchandises à la boutique et gardez les frais de livraison.
                </Text>
              </View>
            )
          : null}
      </View>

      <View style={[styles.card, { backgroundColor: semantic.bgCard }]}>
        <View style={styles.addressRow}>
          <Store size={18} color={colors.green[600]} strokeWidth={2} />
          <View style={styles.addressText}>
            <Text style={[styles.addressLabel, { color: semantic.textTertiary }]}>Retrait</Text>
            <Text style={[styles.addressValue, { color: semantic.textPrimary }]}>
              {`${delivery.supplierShopName}, ${delivery.pickupAddress}`}
            </Text>
            {delivery.status === 'ACCEPTED' && isFutureIso(delivery.pickupReadyAt) && (
              <Text style={[styles.readyHint, { color: semantic.textSecondary }]}>
                {`Colis prêt vers ${formatTime(delivery.pickupReadyAt)}, inutile d'arriver avant`}
              </Text>
            )}
          </View>
          <View style={styles.actionColumn}>
            <Pressable
              style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
              onPress={() => openItinerary(delivery.pickupAddress, delivery.pickupPosition)}
              accessibilityRole="button"
              accessibilityLabel="Itinéraire vers le point de retrait"
            >
              <Navigation size={18} color={colors.green[600]} strokeWidth={2} />
            </Pressable>
            {delivery.supplierContact?.phone
              ? (
                  <Pressable
                    style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
                    onPress={() => callNumber(delivery.supplierContact?.phone ?? null)}
                    accessibilityRole="button"
                    accessibilityLabel={`Appeler la boutique ${delivery.supplierShopName}`}
                  >
                    <Phone size={18} color={colors.green[600]} strokeWidth={2} />
                  </Pressable>
                )
              : null}
            {delivery.supplierContact?.phone
              ? (
                  <Pressable
                    style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
                    onPress={() => openWhatsApp(
                      delivery.supplierContact?.phone ?? '',
                      `Bonjour, je suis le livreur eBio de la commande ${delivery.orderNumber}.`,
                    )}
                    accessibilityRole="button"
                    accessibilityLabel={`Écrire à la boutique ${delivery.supplierShopName} sur WhatsApp`}
                  >
                    <WhatsAppIcon size={18} color={colors.green[600]} />
                  </Pressable>
                )
              : null}
          </View>
        </View>

        <View style={[styles.divider, { backgroundColor: semantic.borderLight }]} />

        {collection
          ? <HubBlock hub={delivery.exportHub ?? null} dropoffAddress={delivery.dropoffAddress} dropoffPosition={delivery.dropoffPosition} />
          : (
              <View style={styles.addressRow}>
                <MapPin size={18} color={colors.coral[400]} strokeWidth={2} />
                <View style={styles.addressText}>
                  <Text style={[styles.addressLabel, { color: semantic.textTertiary }]}>Livraison</Text>
                  <Text style={[styles.addressValue, { color: semantic.textPrimary }]}>{delivery.dropoffAddress}</Text>
                  {delivery.buyerContact
                    ? (
                        <Text style={[styles.contactName, { color: giftLine ? semantic.textPrimaryColor : semantic.textSecondary }]}>
                          {giftLine ?? delivery.buyerContact.name}
                        </Text>
                      )
                    : null}
                </View>
                <View style={styles.actionColumn}>
                  <Pressable
                    style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
                    onPress={() => openItinerary(delivery.dropoffAddress, delivery.dropoffPosition)}
                    accessibilityRole="button"
                    accessibilityLabel="Itinéraire vers le client"
                  >
                    <Navigation size={18} color={colors.green[600]} strokeWidth={2} />
                  </Pressable>
                  {delivery.buyerContact?.phone
                    ? (
                        <Pressable
                          style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
                          onPress={callBuyer}
                          accessibilityRole="button"
                          accessibilityLabel={contactCallLabel}
                        >
                          <Phone size={18} color={colors.green[600]} strokeWidth={2} />
                        </Pressable>
                      )
                    : null}
                  {delivery.buyerContact?.phone
                    ? (
                        <Pressable
                          style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
                          onPress={() => openWhatsApp(
                            delivery.buyerContact?.phone ?? '',
                            giftLine
                              ? `Bonjour, je suis votre livreur eBio : j'apporte le panier envoyé par ${delivery.buyerContact?.payerFirstName ?? 'un proche'}.`
                              : `Bonjour, je suis votre livreur eBio pour la commande ${delivery.orderNumber}.`,
                          )}
                          accessibilityRole="button"
                          accessibilityLabel={giftLine && delivery.buyerContact ? `Écrire à ${delivery.buyerContact.name} sur WhatsApp` : 'Écrire à l\'acheteur sur WhatsApp'}
                        >
                          <WhatsAppIcon size={18} color={colors.green[600]} />
                        </Pressable>
                      )
                    : null}
                  {delivery.buyerContact
                    ? (
                        <Pressable
                          style={[styles.itineraryButton, { backgroundColor: semantic.bgPrimaryLight }]}
                          onPress={openChat}
                          disabled={openingChat}
                          accessibilityRole="button"
                          accessibilityLabel="Envoyer un message au client"
                        >
                          <MessageCircle size={18} color={colors.green[600]} strokeWidth={2} />
                        </Pressable>
                      )
                    : null}
                </View>
              </View>
            )}
      </View>

      <DeliveryItemsCard items={delivery.items ?? []} itemsCount={delivery.itemsCount} />
      <AttachedOrdersCard orders={delivery.attachedOrders ?? []} isCash={isCash} />

      {delivery.status === 'ACCEPTED'
        ? (
            <Pressable style={styles.primary} onPress={() => runTransition('pickup')} accessibilityRole="button" accessibilityLabel="Marquer la commande comme récupérée">
              <Text style={styles.primaryText}>{collection ? 'Colis récupéré chez la boutique' : 'Commande récupérée'}</Text>
            </Pressable>
          )
        : null}
      {collection && (delivery.status === 'PICKED_UP' || delivery.status === 'IN_TRANSIT')
        ? (
            <Pressable style={styles.primary} onPress={onProof} accessibilityRole="button" accessibilityLabel="Déposer le colis au point eBio">
              <Text style={styles.primaryText}>Déposer au point eBio</Text>
            </Pressable>
          )
        : null}
      {!collection && delivery.status === 'PICKED_UP'
        ? (
            <Pressable style={styles.primary} onPress={() => runTransition('start')} accessibilityRole="button" accessibilityLabel="Démarrer la livraison">
              <Text style={styles.primaryText}>En route vers le client</Text>
            </Pressable>
          )
        : null}
      {!collection && delivery.status === 'IN_TRANSIT'
        ? (
            <Pressable style={styles.primary} onPress={onProof} accessibilityRole="button" accessibilityLabel="Confirmer la livraison">
              <Text style={styles.primaryText}>Confirmer la livraison</Text>
            </Pressable>
          )
        : null}

      {!collection && onTheWay && delivery.buyerContact
        ? (
            <BuyerUnreachableCard
              delivery={delivery}
              calledLocally={calledLocally}
              onCall={callBuyer}
              onAction={action => onTransition(action)}
              onChanged={onChanged}
            />
          )
        : null}

      <Pressable
        style={[styles.danger, { borderColor: semantic.borderNormal }]}
        onPress={openSupport}
        disabled={openingSupport}
        accessibilityRole="button"
        accessibilityLabel="Contacter le support eBio"
      >
        <View style={styles.inlineRow}>
          <LifeBuoy size={16} color={semantic.textSecondary} strokeWidth={2} />
          <Text style={[styles.dangerText, { color: semantic.textSecondary }]}>Contacter le support</Text>
        </View>
      </Pressable>

      <Pressable
        style={[styles.danger, { borderColor: colors.coral[400] }]}
        onPress={() => setFailVisible(true)}
        accessibilityRole="button"
        accessibilityLabel="Signaler un problème de livraison"
      >
        <Text style={[styles.dangerText, { color: colors.coral[400] }]}>Signaler un échec</Text>
      </Pressable>

      <Modal visible={failVisible} transparent animationType="fade" onRequestClose={() => setFailVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { backgroundColor: semantic.bgCard }]}>
            <Text style={[styles.modalTitle, { color: semantic.textPrimary }]}>Motif de l'échec</Text>
            {collection
              ? (
                  <Text style={[styles.modalHint, { color: semantic.textSecondary }]}>
                    La collecte sera proposée à un autre livreur.
                  </Text>
                )
              : null}
            {FAIL_REASONS.map((reason) => {
              // Blaming the buyer needs « Client introuvable » and the wait first (012).
              const locked = !collection && BUYER_RELATED_FAIL_REASONS.includes(reason) && !buyerWaitOver
              return (
                <Pressable
                  key={reason}
                  style={[styles.modalOption, { borderColor: semantic.borderLight }]}
                  onPress={() => reportFail(reason)}
                  disabled={locked}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: locked }}
                  accessibilityLabel={failLabels[reason]}
                >
                  <Text style={[styles.modalOptionText, { color: locked ? semantic.textTertiary : semantic.textPrimary }]}>{failLabels[reason]}</Text>
                  {locked
                    ? (
                        <Text style={[styles.modalLockedHint, { color: semantic.textTertiary }]}>
                          Touchez d’abord « Client introuvable » et attendez la fin du décompte
                        </Text>
                      )
                    : null}
                </Pressable>
              )
            })}
            <Pressable
              style={styles.modalCancel}
              onPress={() => setFailVisible(false)}
              accessibilityRole="button"
              accessibilityLabel="Annuler"
            >
              <Text style={[styles.modalCancelText, { color: semantic.textTertiary }]}>Annuler</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: {
    padding: spacing[4],
    paddingBottom: spacing[12],
  },
  pendingBanner: {
    borderRadius: radius.md,
    padding: spacing[3],
    marginBottom: spacing[3],
  },
  pendingText: {
    ...typography.caption,
    textAlign: 'center',
  },
  card: {
    borderRadius: radius.lg,
    padding: spacing[4],
    marginBottom: spacing[3],
  },
  orderNumber: {
    ...typography.caption,
    marginBottom: spacing[3],
  },
  collectionTag: {
    marginBottom: spacing[3],
  },
  hubName: {
    fontFamily: typography.h3.fontFamily,
  },
  modalHint: {
    ...typography.bodyS,
    marginBottom: spacing[2],
  },
  stepper: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  stepItem: {
    alignItems: 'center',
    flex: 1,
  },
  stepDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    marginBottom: spacing[1],
  },
  stepLabel: {
    ...typography.caption,
    fontSize: 10,
    textAlign: 'center',
  },
  addressRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: spacing[3],
  },
  addressText: {
    flex: 1,
  },
  addressLabel: {
    ...typography.overline,
  },
  addressValue: {
    ...typography.bodyS,
    marginTop: 2,
  },
  readyHint: {
    ...typography.caption,
    marginTop: 4,
  },
  contactName: {
    ...typography.caption,
    marginTop: 2,
  },
  /**
   * Itinerary, call, WhatsApp, chat: four 44 px targets would make a 200 px
   * column beside the address, so they line up under it, aligned on the text.
   */
  actionColumn: {
    flexBasis: '100%',
    flexDirection: 'row',
    gap: spacing[2],
    paddingLeft: 18 + spacing[3],
  },
  itineraryButton: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    height: 1,
    marginVertical: spacing[3],
  },
  cashCard: {
    marginTop: spacing[3],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.earth[200],
    backgroundColor: colors.earth[50],
    padding: spacing[3],
    gap: spacing[1],
  },
  cashHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    marginBottom: spacing[1],
  },
  cashTitle: {
    ...typography.h3,
    color: colors.earth[800],
  },
  cashLine: {
    ...typography.bodyS,
    color: colors.earth[800],
  },
  cashHint: {
    ...typography.caption,
    color: colors.earth[600],
    marginTop: spacing[1],
  },
  primary: {
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.green[400],
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[2],
  },
  primaryText: {
    ...typography.caption,
    fontSize: 13,
    color: colors.neutral[0],
  },
  danger: {
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[3],
  },
  dangerText: {
    ...typography.caption,
    fontSize: 13,
  },
  cancelled: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing[6],
  },
  cancelledTitle: {
    ...typography.h2,
  },
  cancelledBody: {
    ...typography.bodyL,
    textAlign: 'center',
    marginTop: spacing[2],
    marginBottom: spacing[5],
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing[5],
  },
  modalCard: {
    alignSelf: 'stretch',
    borderRadius: radius.lg,
    padding: spacing[4],
  },
  modalTitle: {
    ...typography.h3,
    marginBottom: spacing[3],
  },
  modalOption: {
    minHeight: 44,
    justifyContent: 'center',
    borderBottomWidth: 1,
  },
  modalOptionText: {
    ...typography.bodyL,
  },
  modalLockedHint: {
    ...typography.caption,
    marginBottom: spacing[2],
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
  },
  modalCancel: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[2],
  },
  modalCancelText: {
    ...typography.caption,
    fontSize: 13,
  },
})
