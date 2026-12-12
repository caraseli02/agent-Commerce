import type { ColumnDef } from '@tanstack/vue-table';
import { statusColors } from './options';
import type { OrderTableColumns } from '~~/types';
import RowActions from '~/components/dataTable/RowActions.vue';
import IdCell from '~/components/dataTable/IdCell.vue';
import OrderType from '~/components/dataTable/OrderType.vue';
import StatusWithColor from '~/components/dataTable/StatusWithColor.vue';
import UserInfo from '~/components/dataTable/UserInfo.vue';
import CellDate from '~/components/dataTable/CellDate.vue';
import { renderColumnHeader } from '~/components/dataTable/renderColumnHeader';
import { OrderTableColumnsEnum } from '~/components/client-table/order/columns.enum';
import { orderTotalMoney, orderUserInfo } from '~/components/client-table/order/cellValues';

export const columns: ColumnDef<OrderTableColumns>[] = [
  // {
  //   id: 'select',
  //   header: ({ table }) => h(Checkbox,
  //     { 'checked': table.getIsAllPageRowsSelected(), 'onUpdate:checked': value => table.toggleAllPageRowsSelected(!!value), 'ariaLabel': 'Select all', 'class': 'translate-y-0.5' }),
  //   cell: ({ row }) => h(Checkbox,
  //     { 'checked': row.getIsSelected(), 'onUpdate:checked': value => row.toggleSelected(!!value), 'ariaLabel': 'Select row', 'class': 'translate-y-0.5' }),
  //   enableSorting: false,
  //   enableHiding: false,
  // },
  {
    accessorKey: OrderTableColumnsEnum.SHORT_ID,
    header: ({ column }) => renderColumnHeader(column, 'Order'),
    cell: ({ row }) =>
      h(IdCell, {
        IdCell: row.getValue(OrderTableColumnsEnum.SHORT_ID) as string,
        orderId: row.original._id,
      }),
  },
  {
    accessorKey: OrderTableColumnsEnum.TYPE,
    header: ({ column }) => renderColumnHeader(column, 'Type'),
    cell: ({ row }) => h(OrderType, { type: row.getValue('type') as OrderTableColumns['type'] }),
  },
  {
    accessorKey: OrderTableColumnsEnum.USER_NAME,
    header: ({ column }) => renderColumnHeader(column, 'Name'),
    cell: ({ row }) => h(UserInfo, orderUserInfo(row.original)),
  },
  {
    accessorKey: OrderTableColumnsEnum.CREATED_AT,
    header: ({ column }) => renderColumnHeader(column, 'Date'),
    cell: ({ row }) => h(CellDate, { inputDateString: row.getValue(OrderTableColumnsEnum.CREATED_AT) as string }),
  },
  {
    accessorKey: OrderTableColumnsEnum.STATUS,
    header: ({ column }) => renderColumnHeader(column, 'Status'),
    cell: ({ row }) =>
      h(StatusWithColor, {
        status: row.getValue(OrderTableColumnsEnum.STATUS) as string,
        options: statusColors,
        needsAttention: row.original.fulfillmentSummary?.needsAttention ?? false,
      }),
    filterFn: (row, id, value) => {
      return value.includes(row.getValue(id));
    },
  },
  {
    accessorKey: OrderTableColumnsEnum.TOTAL,
    header: ({ column }) => renderColumnHeader(column, 'Total'),
    cell: ({ row }) => {
      const original = row.original as { money?: { currency?: string }; currency?: string };
      return h(
        'div',
        { class: 'inline overflow-hidden' },
        orderTotalMoney(row.getValue(OrderTableColumnsEnum.TOTAL), original.money?.currency ?? original.currency),
      );
    },
  },
  {
    id: 'actions',
    header: ({ column }) => renderColumnHeader(column, 'Actions'),
    cell: ({ row }) => h(RowActions, { row, options: [] }),
  },
];
