import * as T from '@radix-ui/react-tabs'
import { cn } from '@/lib/utils'

export const Tabs = T.Root

export function TabsList({ class: cls, className, ...props }: any) {
  return <T.List {...props} className={cn('inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground', cls, className)} />
}

export function TabsTrigger({ class: cls, className, ...props }: any) {
  return <T.Trigger {...props} className={cn('inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 py-1 text-[13px] font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-card', cls, className)} />
}

export function TabsContent({ class: cls, className, ...props }: any) {
  return <T.Content {...props} className={cn('mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2', cls, className)} />
}
