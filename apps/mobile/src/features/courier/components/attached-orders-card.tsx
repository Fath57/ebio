import type { AttachedOrder } from '../types'
import PackagePlus from 'lucide-react-native/dist/esm/icons/package-plus'
import { StyleSheet, Text, View } from 'react-native'
import { colors, radius, spacing, typography } from '../../../theme/theme'
import { useTheme } from '../../../theme/theme-context'

interface AttachedOrdersCardProps {
  orders: AttachedOrder[]
  isCash: boolean
}

function formatAmount(amount: number): string {
  return `${Math.round(amount).toLocaleString('fr-FR')} FCFA`
}

/**
 * The orders of the same buyer travelling with this run (012): collect them
 * at the same shop, hand them over at the same door with the same code. Cash
 * amounts are per order: the courier pays and collects each one.
 */
export function AttachedOrdersCard({ orders, isCash }: AttachedOrdersCardProps) {
  const { semantic } = useTheme()
  if (orders.length === 0) {
    return null
  }
  return (
    <View style={[styles.card, { backgroundColor: semantic.bgCard, borderColor: colors.green[200] }]}>
      <View style={styles.header}>
        <PackagePlus size={18} color={colors.green[600]} strokeWidth={2} />
        <Text style={[styles.title, { color: semantic.textPrimary }]}>
          {orders.length > 1 ? `${orders.length} commandes en plus, même client` : 'Une commande en plus, même client'}
        </Text>
      </View>
      <Text style={[styles.hint, { color: semantic.textSecondary }]}>
        À récupérer à la même boutique et à remettre ensemble, avec le même code.
      </Text>
      {orders.map(order => (
        <View key={order.deliveryId} style={[styles.row, { borderTopColor: semantic.borderLight }]}>
          <View style={styles.rowMain}>
            <Text style={[styles.orderNumber, { color: semantic.textPrimary }]}>{order.orderNumber}</Text>
            <Text style={[styles.meta, { color: semantic.textSecondary }]}>
              {`${order.itemsCount} article${order.itemsCount > 1 ? 's' : ''}${order.courierFee > 0 ? ` · +${formatAmount(order.courierFee)} pour vous` : ''}`}
            </Text>
            {isCash && order.cashToShop !== null
              ? (
                  <Text style={[styles.meta, { color: colors.earth[800] }]}>
                    {`Espèces : ${formatAmount(order.cashToShop)} à la boutique, ${formatAmount(order.cashToCollect ?? order.totalAmount)} à encaisser`}
                  </Text>
                )
              : null}
          </View>
          <Text
            style={[styles.badge, order.ready ? styles.badgeReady : styles.badgeWaiting]}
            accessibilityLabel={order.ready ? 'Commande prête' : 'Commande en préparation'}
          >
            {order.ready ? 'Prête' : 'En préparation'}
          </Text>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing[4],
    marginBottom: spacing[3],
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  title: { ...typography.h3, flexShrink: 1 },
  hint: { ...typography.bodyS, marginTop: spacing[1], marginBottom: spacing[2] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    borderTopWidth: 1,
    paddingVertical: spacing[3],
  },
  rowMain: { flex: 1 },
  orderNumber: { ...typography.price, fontSize: 14, lineHeight: 18 },
  meta: { ...typography.caption, marginTop: 2 },
  badge: {
    ...typography.caption,
    paddingHorizontal: spacing[2],
    paddingVertical: 2,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  badgeReady: { backgroundColor: colors.green[50], color: colors.green[800] },
  badgeWaiting: { backgroundColor: colors.earth[50], color: colors.earth[800] },
})
