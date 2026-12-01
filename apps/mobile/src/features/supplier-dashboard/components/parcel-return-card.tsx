import PackageOpen from 'lucide-react-native/dist/esm/icons/package-open'
import { useState } from 'react'
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { colors, fonts, radius, spacing, typography } from '../../../theme/theme'
import { useTheme } from '../../../theme/theme-context'
import { apiFetch } from '../../../utils/api-client'
import { appAlert } from '../../common/components/app-alert'

export interface GoodsRefundInfo {
  status: 'PENDING' | 'CONFIRMED' | 'DISPUTED' | 'CANCELLED'
  amount: number
}

interface ParcelReturnCardProps {
  deliveryId: string
  courierName: string | null
  refund: GoodsRefundInfo
  onChanged: () => void
}

function formatAmount(amount: number): string {
  return `${Math.round(amount).toLocaleString('fr-FR')} FCFA`
}

async function readError(res: Response): Promise<string> {
  const data = await res.json().catch(() => ({})) as { message?: string }
  return data.message ?? 'Réessayez dans un instant.'
}

/**
 * A cash order the buyer never took (012): the courier brings the parcel
 * back, and the shop pays back the goods they advanced at pickup, from its
 * wallet, once it holds the parcel again. Or it disputes, and support decides.
 */
export function ParcelReturnCard({ deliveryId, courierName, refund, onChanged }: ParcelReturnCardProps) {
  const { semantic } = useTheme()
  const [busy, setBusy] = useState(false)
  const [disputeOpen, setDisputeOpen] = useState(false)
  const [comment, setComment] = useState('')
  const courier = courierName ?? 'le livreur'

  async function confirmReturn(): Promise<void> {
    setBusy(true)
    try {
      const res = await apiFetch(`/api/deliveries/${deliveryId}/parcel-returned`, { method: 'POST', body: JSON.stringify({}) })
      if (!res.ok) {
        appAlert('Confirmation impossible', await readError(res))
        return
      }
      onChanged()
    }
    catch {
      appAlert('Hors connexion', 'Vérifiez votre connexion et réessayez.')
    }
    finally {
      setBusy(false)
    }
  }

  function askConfirm(): void {
    appAlert(
      'Colis récupéré ?',
      `${formatAmount(refund.amount)} seront rendus à ${courier} depuis le portefeuille de la boutique.`,
      [
        { text: 'Oui, je l’ai', onPress: () => {
          void confirmReturn()
        } },
        { text: 'Annuler', style: 'cancel' },
      ],
    )
  }

  async function sendDispute(): Promise<void> {
    const text = comment.trim()
    if (!text) {
      return
    }
    setBusy(true)
    try {
      const res = await apiFetch(`/api/deliveries/${deliveryId}/parcel-dispute`, { method: 'POST', body: JSON.stringify({ comment: text }) })
      if (!res.ok) {
        appAlert('Envoi impossible', await readError(res))
        return
      }
      setDisputeOpen(false)
      setComment('')
      onChanged()
    }
    catch {
      appAlert('Hors connexion', 'Vérifiez votre connexion et réessayez.')
    }
    finally {
      setBusy(false)
    }
  }

  if (refund.status === 'CONFIRMED' || refund.status === 'CANCELLED') {
    return (
      <Text style={[styles.done, { color: semantic.textSecondary }]}>
        {refund.status === 'CONFIRMED'
          ? `Colis récupéré : ${formatAmount(refund.amount)} rendus à ${courier}.`
          : 'Remboursement des articles annulé par le support eBio.'}
      </Text>
    )
  }

  return (
    <View style={[styles.card, { backgroundColor: colors.earth[50], borderColor: colors.earth[200] }]}>
      <View style={styles.header}>
        <PackageOpen size={18} color={colors.earth[800]} strokeWidth={2.2} />
        <Text style={[styles.title, { color: colors.earth[800] }]}>
          {refund.status === 'DISPUTED' ? 'Retour du colis contesté' : 'Colis à récupérer'}
        </Text>
      </View>
      {refund.status === 'DISPUTED'
        ? (
            <Text style={[styles.body, { color: colors.earth[800] }]}>
              Le support eBio examine votre contestation et vous recontacte.
            </Text>
          )
        : (
            <>
              <Text style={[styles.body, { color: colors.earth[800] }]}>
                {`Le client était injoignable : ${courier} vous rapporte le colis. Il vous avait payé les articles au retrait, ils lui sont rendus quand vous confirmez :`}
              </Text>
              <Text style={[styles.amount, { color: colors.earth[800] }]}>{formatAmount(refund.amount)}</Text>
              <Pressable
                style={[styles.primary, { backgroundColor: colors.green[400] }, busy && styles.disabled]}
                onPress={askConfirm}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="Confirmer que le colis est revenu à la boutique"
              >
                <Text style={styles.primaryText}>Colis récupéré</Text>
              </Pressable>
              <Pressable
                style={[styles.secondary, { borderColor: colors.earth[400] }]}
                onPress={() => setDisputeOpen(true)}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="Contester le retour du colis"
              >
                <Text style={[styles.secondaryText, { color: colors.earth[800] }]}>Contester</Text>
              </Pressable>
            </>
          )}

      <Modal visible={disputeOpen} transparent animationType="fade" onRequestClose={() => setDisputeOpen(false)}>
        <View style={styles.backdrop}>
          <View style={[styles.modal, { backgroundColor: semantic.bgCard }]}>
            <Text style={[styles.modalTitle, { color: semantic.textPrimary }]}>Contester le retour</Text>
            <Text style={[styles.label, { color: semantic.textSecondary }]}>Que s’est-il passé ?</Text>
            <TextInput
              value={comment}
              onChangeText={setComment}
              placeholder="Colis pas rapporté, abîmé, incomplet…"
              placeholderTextColor={semantic.textTertiary}
              multiline
              maxLength={500}
              style={[styles.input, { color: semantic.textPrimary, borderColor: semantic.borderNormal }]}
              accessibilityLabel="Motif de la contestation"
            />
            <Pressable
              style={[styles.primary, { backgroundColor: colors.green[400] }, (!comment.trim() || busy) && styles.disabled]}
              onPress={() => {
                void sendDispute()
              }}
              disabled={!comment.trim() || busy}
              accessibilityRole="button"
              accessibilityLabel="Envoyer la contestation au support"
            >
              <Text style={styles.primaryText}>Envoyer au support</Text>
            </Pressable>
            <Pressable style={styles.cancel} onPress={() => setDisputeOpen(false)} accessibilityRole="button" accessibilityLabel="Annuler">
              <Text style={[styles.secondaryText, { color: semantic.textTertiary }]}>Annuler</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing[4],
    marginTop: spacing[2],
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], marginBottom: spacing[2] },
  title: { ...typography.h3 },
  body: { ...typography.bodyS },
  amount: { ...typography.price, fontSize: 20, lineHeight: 26, marginTop: spacing[1] },
  done: { ...typography.bodyS, marginTop: spacing[2] },
  primary: {
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[3],
  },
  primaryText: { ...typography.caption, fontSize: 13, color: colors.neutral[0] },
  secondary: {
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[2],
  },
  secondaryText: { ...typography.caption, fontSize: 13 },
  disabled: { opacity: 0.6 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing[5],
  },
  modal: { alignSelf: 'stretch', borderRadius: radius.lg, padding: spacing[4] },
  modalTitle: { ...typography.h3, marginBottom: spacing[3] },
  label: { ...typography.caption, marginBottom: spacing[1] },
  input: {
    ...typography.bodyS,
    fontFamily: fonts.sans,
    minHeight: 88,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing[3],
    textAlignVertical: 'top',
  },
  cancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: spacing[1] },
})
