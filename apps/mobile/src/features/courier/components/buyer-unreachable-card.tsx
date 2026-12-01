import type { Delivery } from '../types'
import Clock from 'lucide-react-native/dist/esm/icons/clock'
import UserX from 'lucide-react-native/dist/esm/icons/user-x'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { colors, radius, spacing, typography } from '../../../theme/theme'
import { useTheme } from '../../../theme/theme-context'
import { appAlert } from '../../common/components/app-alert'

type UnreachableAction = 'buyer-unreachable' | 'close-unreachable'

interface BuyerUnreachableCardProps {
  delivery: Delivery
  /** A call was made from this screen and is still queued: the server may not know it yet. */
  calledLocally: boolean
  onCall: () => void
  onAction: (action: UnreachableAction) => Promise<{ ok: boolean, queued: boolean, errorMessage?: string }>
  onChanged: () => void
}

/** Seconds left before `iso`, never negative. */
function secondsLeft(iso: string | null | undefined, now: number): number {
  if (!iso) {
    return 0
  }
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 1000))
}

function formatLeft(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes} min ${rest.toString().padStart(2, '0')} s`
}

/**
 * The courier at the door without the buyer (012): call, then « Client
 * introuvable » alerts the buyer and starts the wait; once it is over the run
 * can be closed as unreachable, and the courier is paid for the trip.
 */
export function BuyerUnreachableCard({ delivery, calledLocally, onCall, onAction, onChanged }: BuyerUnreachableCardProps) {
  const { semantic } = useTheme()
  const wait = delivery.buyerWait ?? null
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)

  const alerted = Boolean(wait?.alertedAt)
  const left = secondsLeft(wait?.waitEndsAt, now)
  const waitOver = alerted && left === 0
  const hasCalled = calledLocally || (wait?.callAttempts ?? 0) > 0

  useEffect(() => {
    if (!alerted || waitOver) {
      return undefined
    }
    const timer = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      clearInterval(timer)
    }
  }, [alerted, waitOver])

  async function run(action: UnreachableAction): Promise<void> {
    if (busy) {
      return
    }
    setBusy(true)
    try {
      const result = await onAction(action)
      if (result.ok || result.queued) {
        onChanged()
      }
      else {
        appAlert('Action impossible', result.errorMessage ?? 'Réessayez dans un instant.')
      }
    }
    finally {
      setBusy(false)
    }
  }

  function askAlert(): void {
    if (!hasCalled) {
      appAlert(
        'Appelez d’abord le client',
        'L’appel est noté, même s’il ne répond pas. Ensuite, le client est prévenu et vous attendez quelques minutes.',
        [
          { text: 'Appeler', onPress: onCall },
          { text: 'Annuler', style: 'cancel' },
        ],
      )
      return
    }
    void run('buyer-unreachable')
  }

  function askClose(): void {
    appAlert(
      'Clôturer la course ?',
      'Le client ne s’est pas manifesté. La course vous est payée et vous rapportez le colis à la boutique.',
      [
        { text: 'Clôturer', style: 'destructive', onPress: () => {
          void run('close-unreachable')
        } },
        { text: 'Attendre encore', style: 'cancel' },
      ],
    )
  }

  if (!alerted) {
    return (
      <Pressable
        style={[styles.secondary, { borderColor: semantic.borderNormal }]}
        onPress={askAlert}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel="Client introuvable : prévenir le client et attendre"
      >
        <UserX size={18} color={semantic.textPrimary} strokeWidth={2} />
        <Text style={[styles.secondaryText, { color: semantic.textPrimary }]}>Client introuvable</Text>
      </Pressable>
    )
  }

  return (
    <View style={[styles.card, { backgroundColor: colors.earth[50], borderColor: colors.earth[200] }]} accessibilityRole="summary">
      <View style={styles.header}>
        <Clock size={18} color={colors.earth[800]} strokeWidth={2.2} />
        <Text style={[styles.title, { color: colors.earth[800] }]}>
          {waitOver ? 'Attente terminée' : 'Le client a été prévenu'}
        </Text>
      </View>
      {waitOver
        ? (
            <Text style={[styles.body, { color: colors.earth[800] }]}>
              Personne ne s’est manifesté. Vous pouvez clôturer la course : elle vous est payée.
            </Text>
          )
        : (
            <View accessibilityLiveRegion="polite">
              <Text style={[styles.body, { color: colors.earth[800] }]}>
                Restez sur place, il peut vous rappeler. Temps restant :
              </Text>
              <Text style={[styles.countdown, { color: colors.earth[800] }]} accessibilityLabel={`Encore ${Math.ceil(left / 60)} minutes`}>
                {formatLeft(left)}
              </Text>
            </View>
          )}
      {waitOver
        ? (
            <Pressable
              style={[styles.close, { backgroundColor: colors.coral[400] }]}
              onPress={askClose}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Clôturer la course : client injoignable"
            >
              <Text style={styles.closeText}>Clôturer : client injoignable</Text>
            </Pressable>
          )
        : null}
    </View>
  )
}

const styles = StyleSheet.create({
  secondary: {
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    marginTop: spacing[3],
  },
  secondaryText: {
    ...typography.caption,
    fontSize: 13,
  },
  card: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing[4],
    marginTop: spacing[3],
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    marginBottom: spacing[2],
  },
  title: {
    ...typography.h3,
  },
  body: {
    ...typography.bodyS,
  },
  countdown: {
    ...typography.price,
    fontSize: 24,
    lineHeight: 30,
    marginTop: spacing[1],
  },
  close: {
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing[3],
  },
  closeText: {
    ...typography.caption,
    fontSize: 13,
    color: colors.neutral[0],
  },
})
