import type { Resolver } from 'react-hook-form'
import { Button } from '@boilerstone/ui/components/primitives/button'
import { Checkbox } from '@boilerstone/ui/components/primitives/checkbox'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@boilerstone/ui/components/primitives/form'
import { Input } from '@boilerstone/ui/components/primitives/input'
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

/** Same bounds as the API. */
const buyerUnreachableSchema = z.object({
  waitMinutes: z.coerce.number().int().min(3).max(15),
  gateEnforced: z.boolean(),
})

export type BuyerUnreachableFormData = z.infer<typeof buyerUnreachableSchema>

interface BuyerUnreachableFormProps {
  policy: BuyerUnreachableFormData
  onSubmit: (policy: BuyerUnreachableFormData) => void
  isPending: boolean
}

/**
 * The courier who cannot find the buyer (012): how long they wait after the
 * buyer is alerted, and whether « client absent » / « adresse introuvable »
 * need that wait first (on once every courier has the new app).
 */
export function BuyerUnreachableForm({ policy, onSubmit, isPending }: BuyerUnreachableFormProps) {
  const { t } = useTranslation()
  const form = useForm<BuyerUnreachableFormData>({
    resolver: zodResolver(buyerUnreachableSchema) as Resolver<BuyerUnreachableFormData>,
    defaultValues: policy,
  })

  useEffect(() => {
    form.reset(policy)
  }, [policy, form])

  return (
    <Form {...form}>
      <form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)}>
        <FormField
          control={form.control}
          name="waitMinutes"
          render={({ field }) => (
            <FormItem>
              <FormLabel htmlFor="buyer-wait-minutes">{t('admin.settings.buyerUnreachable.wait')}</FormLabel>
              <FormControl>
                <div className="flex items-center gap-2">
                  <Input id="buyer-wait-minutes" type="number" min={3} max={15} step={1} className="w-36" {...field} />
                  <span className="text-muted-foreground text-sm">{t('admin.settings.buyerUnreachable.unit')}</span>
                </div>
              </FormControl>
              <FormDescription>{t('admin.settings.buyerUnreachable.waitHint')}</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="gateEnforced"
          render={({ field }) => (
            <FormItem className="flex flex-row items-start gap-3 space-y-0">
              <FormControl>
                <Checkbox
                  id="buyer-unreachable-gate"
                  checked={field.value}
                  onCheckedChange={checked => field.onChange(checked === true)}
                />
              </FormControl>
              <div className="space-y-1">
                <FormLabel htmlFor="buyer-unreachable-gate">{t('admin.settings.buyerUnreachable.gate')}</FormLabel>
                <FormDescription>{t('admin.settings.buyerUnreachable.gateHint')}</FormDescription>
              </div>
            </FormItem>
          )}
        />
        <Button type="submit" disabled={isPending}>
          {t('common.save')}
        </Button>
      </form>
    </Form>
  )
}
