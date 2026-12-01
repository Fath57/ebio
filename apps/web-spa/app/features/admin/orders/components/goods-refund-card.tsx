import { Button } from '@boilerstone/ui/components/primitives/button'
import { Card, CardContent, CardHeader, CardTitle } from '@boilerstone/ui/components/primitives/card'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PackageOpen } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmDialog } from '@/features/admin/common/components/confirm-dialog'
import { Can } from '@/lib/casl/can'
import { resolveGoodsRefund } from '../../deliveries/utils/deliveries-queries'

interface GoodsRefundCardProps {
  deliveryId: string
  refund: { status: 'PENDING' | 'CONFIRMED' | 'DISPUTED' | 'CANCELLED', amount: number }
}

function formatAmount(value: number): string {
  return `${Math.round(value).toLocaleString('fr-FR')} FCFA`
}

/**
 * A cash order closed « client injoignable » (012): the shop owes the courier
 * the goods they advanced. The back office settles a dispute, or forces or
 * cancels a refund the shop never confirmed.
 */
export function GoodsRefundCard({ deliveryId, refund }: GoodsRefundCardProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [decision, setDecision] = useState<'CONFIRM' | 'CANCEL' | null>(null)
  const open = refund.status === 'PENDING' || refund.status === 'DISPUTED'

  const mutation = useMutation({
    mutationFn: (choice: 'CONFIRM' | 'CANCEL') => resolveGoodsRefund(deliveryId, choice),
    onSuccess: () => {
      setDecision(null)
      queryClient.invalidateQueries({ queryKey: ['admin', 'deliveries'] })
      queryClient.invalidateQueries({ queryKey: ['admin', 'orders'] })
    },
  })

  const amount = formatAmount(refund.amount)

  return (
    <Card className="md:col-span-2">
      <CardHeader className="flex flex-row items-center gap-2 space-y-0">
        <PackageOpen className="h-4 w-4 text-ebio-earth-600" aria-hidden />
        <CardTitle>{t('admin.orders.detail.goodsRefund.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">{t('admin.orders.detail.goodsRefund.hint')}</p>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">{t('admin.orders.detail.goodsRefund.amount')}</span>
          <span className="font-mono font-medium">{amount}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">{t('admin.orders.detail.goodsRefund.statusLabel')}</span>
          <span className="font-medium">{t(`admin.orders.detail.goodsRefund.status.${refund.status}`)}</span>
        </div>
        {open && (
          <Can action="manage" subject="Delivery">
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" onClick={() => setDecision('CONFIRM')}>
                {t('admin.orders.detail.goodsRefund.confirm')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDecision('CANCEL')}>
                {t('admin.orders.detail.goodsRefund.cancel')}
              </Button>
            </div>
          </Can>
        )}
      </CardContent>
      <ConfirmDialog
        open={decision !== null}
        onOpenChange={(next) => {
          if (!next) {
            setDecision(null)
          }
        }}
        title={t(decision === 'CANCEL' ? 'admin.orders.detail.goodsRefund.cancelTitle' : 'admin.orders.detail.goodsRefund.confirmTitle')}
        description={t(decision === 'CANCEL' ? 'admin.orders.detail.goodsRefund.cancelDescription' : 'admin.orders.detail.goodsRefund.confirmDescription', { amount })}
        confirmLabel={t(decision === 'CANCEL' ? 'admin.orders.detail.goodsRefund.cancel' : 'admin.orders.detail.goodsRefund.confirm')}
        destructive={decision === 'CANCEL'}
        isPending={mutation.isPending}
        error={mutation.error instanceof Error ? mutation.error.message : null}
        onConfirm={() => {
          if (decision) {
            mutation.mutate(decision)
          }
        }}
      />
    </Card>
  )
}
