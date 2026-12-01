import type { Resolver } from 'react-hook-form'
import { Button } from '@boilerstone/ui/components/primitives/button'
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
const orderAttachmentSchema = z.object({
  radiusMeters: z.coerce.number().int().min(30).max(500),
  supplement: z.coerce.number().int().min(0).max(1000),
  maxOrders: z.coerce.number().int().min(2).max(10),
})

export type OrderAttachmentFormData = z.infer<typeof orderAttachmentSchema>

interface OrderAttachmentFormProps {
  policy: OrderAttachmentFormData
  onSubmit: (policy: OrderAttachmentFormData) => void
  isPending: boolean
}

type FieldName = keyof OrderAttachmentFormData

const FIELDS: Array<{ name: FieldName, id: string, min: number, max: number, step: number, unitKey: string }> = [
  { name: 'supplement', id: 'attach-supplement', min: 0, max: 1000, step: 25, unitKey: 'fcfa' },
  { name: 'radiusMeters', id: 'attach-radius', min: 30, max: 500, step: 10, unitKey: 'meters' },
  { name: 'maxOrders', id: 'attach-max-orders', min: 2, max: 10, step: 1, unitKey: 'orders' },
]

/**
 * A second order of the same buyer and shop, to the same place, while the
 * first is not picked up (012): it travels with it, its delivery fee is the
 * supplement, all of it the courier's.
 */
export function OrderAttachmentForm({ policy, onSubmit, isPending }: OrderAttachmentFormProps) {
  const { t } = useTranslation()
  const form = useForm<OrderAttachmentFormData>({
    resolver: zodResolver(orderAttachmentSchema) as Resolver<OrderAttachmentFormData>,
    defaultValues: policy,
  })

  useEffect(() => {
    form.reset(policy)
  }, [policy, form])

  return (
    <Form {...form}>
      <form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)}>
        {FIELDS.map(spec => (
          <FormField
            key={spec.name}
            control={form.control}
            name={spec.name}
            render={({ field }) => (
              <FormItem>
                <FormLabel htmlFor={spec.id}>{t(`admin.settings.orderAttachment.${spec.name}`)}</FormLabel>
                <FormControl>
                  <div className="flex items-center gap-2">
                    <Input id={spec.id} type="number" min={spec.min} max={spec.max} step={spec.step} className="w-36" {...field} />
                    <span className="text-muted-foreground text-sm">{t(`admin.settings.orderAttachment.units.${spec.unitKey}`)}</span>
                  </div>
                </FormControl>
                <FormDescription>{t(`admin.settings.orderAttachment.${spec.name}Hint`)}</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        ))}
        <Button type="submit" disabled={isPending}>
          {t('common.save')}
        </Button>
      </form>
    </Form>
  )
}
