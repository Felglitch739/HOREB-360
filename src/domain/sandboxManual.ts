import { createExampleState } from './examples';
import {
  DEFAULT_SUPPLY_ITEMS,
  assignOrderMachines,
  buildDemoShowcaseMachines,
  captureEncargoPayment,
  confirmPaymentLine,
  createOrder,
  getBranchMachines,
  getOrderPendingCents,
  seedSampleCustomersForTesting,
  upsertCustomer,
  upsertExpense,
  upsertMachine,
  upsertSupplyItem,
} from './rules';
import type { BranchId, DemoState } from './types';

export type TourTabId =
  | 'inicio'
  | 'mostrador'
  | 'ordenes'
  | 'equipos'
  | 'clientes'
  | 'caja'
  | 'admin'
  | 'ajustes';

export type AdminTourTabId = 'resumen' | 'equipos' | 'finanzas' | 'gastos' | 'clientes' | 'rifas' | 'ajustes';

export type GuidedAction =
  | { type: 'click'; selector: string; caption: string; onlyIfMissingSelector?: string; delayMs?: number }
  | { type: 'type'; selector: string; text: string; caption: string; charDelayMs?: number }
  | { type: 'check'; selector: string; checked: boolean; caption: string; delayMs?: number }
  | { type: 'pause'; ms: number; caption?: string };

export interface WalkthroughStep {
  tab: TourTabId;
  adminTab?: AdminTourTabId;
  selector: string;
  adminSelector?: string;
  title: string;
  description: string;
  tip?: string;
  simLabel?: string;
  demoActions?: GuidedAction[];
  simulate?: (state: DemoState, branchId: BranchId) => DemoState;
}

export interface WalkthroughFlow {
  id: string;
  scope: 'admin' | 'pos' | 'both';
  featured?: boolean;
  title: string;
  subtitle: string;
  badge: string;
  durationLabel: string;
  steps: WalkthroughStep[];
}

/**
 * Crea un estado de práctica aislado en memoria con órdenes activas,
 * saldos por cobrar, clientes de lealtad 10+1 y 44 máquinas de demostración.
 * Nunca se persiste ni se envía a Supabase.
 */
export function createTrainingSandboxState(base = new Date()): DemoState {
  let state = createExampleState(base);
  const nowIso = base.toISOString();

  // Preparar clientes y boletos ficticios para el sorteo de práctica.
  const custRes = seedSampleCustomersForTesting(state, 'lomas', 'Modo Práctica', nowIso);
  if (custRes.ok) {
    state = custRes.state;
  }
  const extraCustomers = [
    { branchId: 'trevino' as const, name: 'Mateo Castillo [Demo]', phone: '8682113344', contactConsent: true },
    { branchId: 'trevino' as const, name: 'Valeria Ortiz [Demo]', phone: '8682557788', contactConsent: false },
  ];
  for (const extra of extraCustomers) {
    const res = upsertCustomer(state, extra.branchId, extra, 'Modo Práctica', nowIso);
    if (res.ok) state = res.state;
  }

  const customers = state.customers ?? [];
  const tickets = state.raffleTickets ?? [];
  const year = Number(new Intl.DateTimeFormat('en', {
    timeZone: 'America/Matamoros', year: 'numeric',
  }).format(base));
  if (customers.length > 0) {
    const existing = tickets.filter((ticket) => ticket.year === year);
    const extraTickets = Array.from({ length: Math.max(0, 20 - existing.length) }, (_, index) => {
      const number = String(index + 1).padStart(4, '0');
      const customer = customers[index % customers.length];
      return {
        id: `rt-practica-${year}-${number}`,
        ticketCode: `DEMO-${year}-${number}`,
        year,
        customerId: customer.id,
        customerName: customer.name,
        customerPhone: customer.phone,
        orderId: `sorteo-practica-${number}`,
        orderFolio: `DEMO-${number}`,
        branchId: customer.createdBranchId ?? 'lomas' as const,
        issuedAt: nowIso,
      };
    });
    state = { ...state, raffleTickets: [...tickets, ...extraTickets] };
  }

  // Sembrar 44 máquinas de demostración (11+11 Lomas y 11+11 Treviño) con estados variados
  state = {
    ...state,
    machines: [
      ...buildDemoShowcaseMachines('lomas', base),
      ...buildDemoShowcaseMachines('trevino', base),
    ],
  };

  // Vincular órdenes en etapa 'lavado' o 'secado' con equipos disponibles en su sucursal
  for (const branchId of ['lomas', 'trevino'] as const) {
    for (const order of state.orders.filter((o) => o.branchId === branchId)) {
      if (order.encargoStage === 'lavado') {
        const freeWasher = getBranchMachines(state, branchId).find(
          (m) => m.kind === 'lavadora' && m.status === 'disponible',
        );
        if (freeWasher) {
          const assigned = assignOrderMachines(state, order.id, [freeWasher.id], 'Modo Práctica', nowIso);
          if (assigned.ok) state = assigned.state;
        }
      } else if (order.encargoStage === 'secado') {
        const freeDryer = getBranchMachines(state, branchId).find(
          (m) => m.kind === 'secadora' && m.status === 'disponible',
        );
        if (freeDryer) {
          const assigned = assignOrderMachines(state, order.id, [freeDryer.id], 'Modo Práctica', nowIso);
          if (assigned.ok) state = assigned.state;
        }
      }
    }
  }

  // Vincular órdenes de Treviño con sus clientes locales
  const trevCust = (state.customers ?? []).find((c) => c.createdBranchId === 'trevino');
  state = {
    ...state,
    orders: state.orders.map((o) => {
      if (o.branchId === 'trevino' && !o.customerId && trevCust) {
        return { ...o, customerId: trevCust.id, customerPhone: trevCust.phone };
      }
      return o;
    }),
  };

  // Crear un encargo explícito "Cobrar al recoger" sin pagos registrados ($140.00 pendientes)
  const unpaidOrder = createOrder(state, {
    branchId: 'lomas',
    now: nowIso,
    serviceType: 'encargo',
    customerAlias: 'Roberto Garza (Demo)',
    comboCount: 2,
    weightKg: 8.5,
    notes: 'Separar ropa blanca (Demo)',
    paymentLines: [],
    actorLabel: 'Modo Práctica',
  });
  if (unpaidOrder.ok) {
    state = unpaidOrder.state;
  }

  // Crear un encargo con anticipo parcial ($50.00 de $140.00 -> $90.00 pendientes)
  const partialOrder = createOrder(state, {
    branchId: 'lomas',
    now: nowIso,
    serviceType: 'encargo',
    customerAlias: 'Patricia Vega (Anticipo Demo)',
    comboCount: 2,
    allowPartialPayment: true,
    paymentLines: [{ method: 'efectivo', amountCents: 5000, cashReceivedCents: 5000 }],
    actorLabel: 'Modo Práctica',
  });
  if (partialOrder.ok) {
    state = partialOrder.state;
  }

  // Sembrar catálogo de insumos y gastos demo en Lomas y Treviño
  for (const branchId of ['lomas', 'trevino'] as const) {
    for (const sup of DEFAULT_SUPPLY_ITEMS) {
      const supRes = upsertSupplyItem(state, branchId, sup, 'Modo Práctica', nowIso);
      if (supRes.ok) state = supRes.state;
    }
  }

  const matamorosDay = (daysAgo: number) => {
    const d = new Date(base.getTime() - daysAgo * 86_400_000);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Matamoros',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  };

  const sampleExpenses = [
    {
      branchId: 'lomas' as const,
      date: matamorosDay(0),
      category: 'insumos' as const,
      concept: 'Jabón líquido',
      unitLabel: 'garrafa',
      quantity: 4,
      unitCostCents: 18000,
      notes: 'Compra semanal de detergente líquido',
    },
    {
      branchId: 'lomas' as const,
      date: matamorosDay(1),
      category: 'insumos' as const,
      concept: 'Jabón para lavadora',
      unitLabel: 'unidad',
      quantity: 6,
      unitCostCents: 7000,
      notes: 'Reposición de mostrador',
    },
    {
      branchId: 'lomas' as const,
      date: matamorosDay(2),
      category: 'luz' as const,
      concept: 'Recibo CFE bimestral (parcial semana)',
      unitLabel: 'recibo',
      quantity: 1,
      unitCostCents: 145000,
    },
    {
      branchId: 'trevino' as const,
      date: matamorosDay(1),
      category: 'insumos' as const,
      concept: 'Suavizante concentrado',
      unitLabel: 'garrafa',
      quantity: 3,
      unitCostCents: 12500,
    },
    {
      branchId: 'trevino' as const,
      date: matamorosDay(3),
      category: 'gas' as const,
      concept: 'Recarga de gas para secadoras',
      unitLabel: 'carga',
      quantity: 1,
      unitCostCents: 98000,
    },
    {
      branchId: 'trevino' as const,
      date: matamorosDay(2),
      category: 'mantenimiento' as const,
      concept: 'Limpieza de trampas y revisión de válvulas',
      unitLabel: 'servicio',
      quantity: 1,
      unitCostCents: 65000,
    },
  ];
  for (const exp of sampleExpenses) {
    const expRes = upsertExpense(state, exp.branchId, exp, 'Modo Práctica', nowIso);
    if (expRes.ok) state = expRes.state;
  }

  return state;
}

export const WALKTHROUGH_FLOWS: readonly WalkthroughFlow[] = [
  {
    id: 'recorrido-general-admin',
    scope: 'admin',
    featured: true,
    title: 'Recorrido por Dirección',
    subtitle: 'Qué revisar en cada pantalla del panel de encargado.',
    badge: 'Dirección',
    durationLabel: '6 pasos',
    steps: [
      {
        tab: 'inicio',
        adminTab: 'resumen',
        selector: '[data-tour-id="admin-kpis"]',
        title: 'Centro de Control',
        description:
          'Resumen de Lomas y Treviño: ventas cobradas, órdenes abiertas, saldos por cobrar y gráfica semanal.',
      },
      {
        tab: 'equipos',
        adminTab: 'equipos',
        selector: '[data-tour-id="floor-summary"]',
        title: 'Mapa de equipos',
        description:
          'Las 44 máquinas de Lomas y Treviño. Filtra libres, en uso o fuera de servicio.',
      },
      {
        tab: 'caja',
        adminTab: 'finanzas',
        selector: '[data-tour-page="finanzas"]',
        title: 'Finanzas y cortes',
        description:
          'Revisa turnos abiertos, confirma transferencias y descarga reportes en Excel.',
      },
      {
        tab: 'admin',
        adminTab: 'gastos',
        selector: '[data-tour-id="gastos-kpis"]',
        title: 'Gastos y ganancia',
        description:
          'Anota compras de insumos y gastos de tienda para ver cuánto quedó libre.',
      },
      {
        tab: 'clientes',
        adminTab: 'clientes',
        selector: '[data-tour-page="clientes"]',
        title: 'Clientes y rifa',
        description:
          'Consulta sellos de lealtad 10+1 y los boletos para la rifa anual.',
      },
      {
        tab: 'ajustes',
        adminTab: 'ajustes',
        selector: '[data-tour-page="ajustes"]',
        title: 'Ajustes y mostrador',
        description:
          'Cambia precios, agrega productos o pásate a la vista de Mostrador.',
      },
    ],
  },
  {
    id: 'recorrido-general-pos',
    scope: 'pos',
    featured: true,
    title: 'Recorrido por Mostrador',
    subtitle: 'Lo básico del turno: cobrar, entregar y cerrar caja.',
    badge: 'Mostrador',
    durationLabel: '7 pasos',
    steps: [
      {
        tab: 'inicio',
        adminTab: 'resumen',
        selector: '[data-tour="overview-stats"]',
        title: 'Inicio del turno',
        description:
          'Muestra lo cobrado en el turno, saldos pendientes y accesos directos.',
      },
      {
        tab: 'mostrador',
        adminTab: 'resumen',
        selector: '#checkout-form',
        title: 'Mostrador',
        description:
          'Registra ventas de autoservicio o encargo, agrega cliente y cobra.',
      },
      {
        tab: 'ordenes',
        adminTab: 'resumen',
        selector: '[data-tour="orders-panel"]',
        title: 'Órdenes y entrega',
        description:
          'Mueve cada folio de lavado a listo y entrega. Aquí cobras saldos y avisas por WhatsApp.',
      },
      {
        tab: 'equipos',
        adminTab: 'equipos',
        selector: '[data-tour-page="equipos"]',
        title: 'Equipos de sucursal',
        description:
          'Checa qué lavadora o secadora está libre antes de asignarla a una orden.',
      },
      {
        tab: 'clientes',
        adminTab: 'clientes',
        selector: '[data-tour-page="clientes"]',
        title: 'Clientes y sellos',
        description:
          'Busca por nombre o teléfono, da de alta clientes y revisa sus combos gratis.',
      },
      {
        tab: 'caja',
        adminTab: 'finanzas',
        selector: '[data-tour="caja-panel"]',
        title: 'Caja y corte',
        description:
          'Cuenta billetes y monedas, anota salidas de dinero y cierra el turno.',
      },
      {
        tab: 'ajustes',
        adminTab: 'ajustes',
        selector: '[data-tour-page="ajustes"]',
        title: 'Ajustes de sucursal',
        description:
          'Configura el rollo del ticket (80 mm o 58 mm), abre el manual o vuelve a Dirección.',
      },
    ],
  },
  {
    id: 'orden-completa',
    scope: 'pos',
    title: 'Orden nueva con cliente y cobro',
    subtitle: 'Alta de cliente, suma de servicios y cobro en efectivo.',
    badge: 'Mostrador',
    durationLabel: '4 pasos',
    steps: [
      {
        tab: 'mostrador',
        adminTab: 'resumen',
        selector: '[data-tour-id="pos-service-toggle"]',
        title: 'Elige Autoservicio o Encargo',
        description:
          'Autoservicio si el cliente lava aquí; Encargo si deja la ropa para lavar y entregar después.',
        simLabel: 'Cambiar a Encargo',
        demoActions: [
          {
            type: 'click',
            selector: '[data-tour-id="pos-service-encargo"]',
            caption: 'Cambiando a Encargo…',
          },
        ],
      },
      {
        tab: 'mostrador',
        adminTab: 'clientes',
        selector: '[data-tour-id="pos-new-customer-btn"]',
        title: 'Registra al cliente sin salir',
        description:
          'Abre Nuevo cliente y registra su nombre y teléfono. Marca WhatsApp si el cliente autorizó los avisos.',
        tip: 'Puedes cobrar sin ficha si va de paso.',
        simLabel: 'Llenar alta de prueba',
        demoActions: [
          {
            type: 'click',
            selector: '[data-tour-id="pos-new-customer-btn"]',
            onlyIfMissingSelector: '[data-tour-id="pos-new-customer-name"]',
            caption: 'Abriendo alta de cliente…',
          },
          {
            type: 'type',
            selector: '[data-tour-id="pos-new-customer-name"]',
            text: 'Ana Sofía Garza (Demo)',
            caption: 'Escribiendo nombre de prueba…',
          },
          {
            type: 'type',
            selector: '[data-tour-id="pos-new-customer-phone"]',
            text: '8685550192',
            caption: 'Escribiendo teléfono…',
          },
          {
            type: 'check',
            selector: '[data-tour-id="pos-new-customer-consent"]',
            checked: true,
            caption: 'Activando aviso por WhatsApp…',
          },
          {
            type: 'pause',
            ms: 450,
            caption: 'Guardando ficha…',
          },
          {
            type: 'click',
            selector: '[data-tour-id="pos-new-customer-save"]',
            caption: 'Cliente guardado en práctica.',
          },
        ],
        simulate: (state, branchId) => {
          const uniquePhone = `868${String(Math.floor(1000000 + Math.random() * 8999999))}`;
          const res = upsertCustomer(
            state,
            branchId,
            {
              name: 'Ana Sofía Garza (Demo)',
              phone: uniquePhone,
              contactConsent: true,
            },
            'Modo Práctica',
          );
          return res.ok ? res.state : state;
        },
      },
      {
        tab: 'mostrador',
        adminTab: 'equipos',
        selector: '.pos-catalog-grid',
        title: 'Suma servicios al pedido',
        description:
          'Toca + en cada servicio. En encargo eliges si paga completo, deja anticipo o paga al recoger.',
        simLabel: 'Sumar 2 combos ($140)',
        demoActions: [
          {
            type: 'click',
            selector: '[data-tour-id="pos-catalog-add-combo"]',
            caption: 'Agregando primer combo ($70)…',
          },
          {
            type: 'pause',
            ms: 350,
          },
          {
            type: 'click',
            selector: '[data-tour-id="pos-catalog-add-combo"]',
            caption: 'Agregando segundo combo ($140)…',
          },
        ],
      },
      {
        tab: 'mostrador',
        adminTab: 'finanzas',
        selector: '.pos-payment-col',
        title: 'Cobra y guarda el folio',
        description:
          'Anota el billete recibido o cambia a Tarjeta, Transferencia o Mixto. El cambio sale solo.',
        simLabel: 'Cobrar con $200 y guardar',
        demoActions: [
          {
            type: 'type',
            selector: '#cash-received-input',
            text: '200',
            caption: 'Capturando $200 en efectivo ($60 de cambio)…',
          },
          {
            type: 'pause',
            ms: 550,
            caption: 'Guardando folio…',
          },
          {
            type: 'click',
            selector: '[data-tour-id="pos-submit-order"]',
            caption: 'Orden guardada en práctica.',
          },
        ],
        simulate: (state, branchId) => {
          const customer = (state.customers ?? [])[0];
          const res = createOrder(state, {
            branchId,
            serviceType: 'encargo',
            customerAlias: customer ? customer.name : 'Ana Sofía Garza (Demo)',
            customerId: customer?.id,
            comboCount: 2,
            paymentLines: [{ method: 'efectivo', amountCents: 14000, cashReceivedCents: 20000 }],
            actorLabel: 'Modo Práctica',
          });
          return res.ok ? res.state : state;
        },
      },
    ],
  },
  {
    id: 'equipos-monitoreo',
    scope: 'admin',
    title: 'Mapa de máquinas y filtros',
    subtitle: 'Revisa lavadoras y secadoras en uso o paradas.',
    badge: 'Equipos',
    durationLabel: '3 pasos',
    steps: [
      {
        tab: 'equipos',
        adminTab: 'equipos',
        selector: '[data-tour-id="floor-summary"]',
        title: 'Filtra por estado',
        description:
          'Cambia entre Disponibles, En uso y Fuera de servicio para ubicar rápido cada equipo.',
        simLabel: 'Probar filtros',
        demoActions: [
          {
            type: 'click',
            selector: '[data-tour-id="floor-filter-en_uso"]',
            caption: 'Mostrando equipos en uso…',
          },
          {
            type: 'pause',
            ms: 950,
          },
          {
            type: 'click',
            selector: '[data-tour-id="floor-filter-fuera_de_servicio"]',
            caption: 'Mostrando fuera de servicio…',
          },
          {
            type: 'pause',
            ms: 950,
          },
          {
            type: 'click',
            selector: '[data-tour-id="floor-filter-todos"]',
            caption: 'Mostrando todas de nuevo.',
          },
        ],
      },
      {
        tab: 'equipos',
        adminTab: 'equipos',
        selector: '.floor-tile-grid, .machine-grid',
        title: 'Revisa folios asignados',
        description:
          'Cada equipo ocupado muestra su folio y tiempo restante para contestar rápido en mostrador.',
      },
      {
        tab: 'equipos',
        adminTab: 'equipos',
        selector: '[data-tour-id="floor-add-machine-btn"], .equipos-toolbar',
        title: 'Da de alta un equipo',
        description:
          'Usa Agregar equipo para capturar clave, tipo y capacidad en kilos.',
        simLabel: 'Agregar lavadora de prueba',
        simulate: (state, branchId) => {
          const codeNum = getBranchMachines(state, branchId).length + 1;
          const res = upsertMachine(
            state,
            branchId,
            {
              code: `LD${codeNum}`,
              name: `Lavadora Demo #${codeNum}`,
              kind: 'lavadora',
            },
            'Modo Práctica',
          );
          return res.ok ? res.state : state;
        },
      },
    ],
  },
  {
    id: 'gastos-ganancia',
    scope: 'admin',
    title: 'Gastos e insumos de sucursal',
    subtitle: 'Registra compras y ve cuánto queda de ganancia.',
    badge: 'Finanzas',
    durationLabel: '3 pasos',
    steps: [
      {
        tab: 'admin',
        adminTab: 'gastos',
        selector: '[data-tour-id="gastos-kpis"]',
        title: 'Ingresos contra gastos',
        description:
          'Arriba ves lo cobrado, lo gastado en el periodo y la ganancia neta resultante.',
      },
      {
        tab: 'admin',
        adminTab: 'gastos',
        selector: '[data-tour-id="gastos-form"]',
        title: 'Captura un gasto o compra',
        description:
          'Elige un insumo del catálogo o escríbelo, pon cantidad y costo unitario; el total se calcula solo.',
        simLabel: 'Anotar compra de jabón ($720)',
        demoActions: [
          {
            type: 'type',
            selector: '#exp-concept',
            text: 'Jabón líquido',
            caption: 'Capturando concepto…',
          },
          {
            type: 'type',
            selector: '#exp-unit',
            text: 'garrafa',
            caption: 'Anotando unidad…',
          },
          {
            type: 'type',
            selector: '#exp-qty',
            text: '4',
            caption: 'Cantidad: 4 garrafas…',
          },
          {
            type: 'type',
            selector: '#exp-cost',
            text: '180',
            caption: 'Costo unitario $180 ($720 total)…',
          },
          {
            type: 'pause',
            ms: 550,
            caption: 'Guardando gasto…',
          },
          {
            type: 'click',
            selector: '[data-tour-id="gastos-submit-btn"]',
            caption: 'Gasto registrado en práctica.',
          },
        ],
      },
      {
        tab: 'admin',
        adminTab: 'gastos',
        selector: '[data-tour-id="gastos-categories"]',
        title: 'Filtra y exporta a Excel',
        description:
          'Toca una categoría para filtrar los movimientos o descarga el reporte en Excel.',
      },
    ],
  },
  {
    id: 'clientes-lealtad',
    scope: 'both',
    title: 'Clientes, sellos 10+1 y rifa',
    subtitle: 'Alta de ficha, combos gratis y boletos de fin de año.',
    badge: 'Clientes',
    durationLabel: '3 pasos',
    steps: [
      {
        tab: 'clientes',
        adminTab: 'clientes',
        selector: '[data-tour-id="clientes-new-btn"]',
        title: 'Crea una ficha de cliente',
        description:
          'Presiona Nuevo cliente, anota nombre, celular y si autoriza avisos de WhatsApp.',
        simLabel: 'Registrar clienta de prueba',
        demoActions: [
          {
            type: 'click',
            selector: '[data-tour-id="clientes-new-btn"]',
            onlyIfMissingSelector: '[data-tour-id="clientes-name-input"]',
            caption: 'Abriendo formulario…',
          },
          {
            type: 'type',
            selector: '[data-tour-id="clientes-name-input"]',
            text: 'Valentina Ruiz (Demo)',
            caption: 'Escribiendo nombre…',
          },
          {
            type: 'type',
            selector: '[data-tour-id="clientes-phone-input"]',
            text: '8684129901',
            caption: 'Escribiendo celular…',
          },
          {
            type: 'check',
            selector: '[data-tour-id="clientes-consent-checkbox"]',
            checked: true,
            caption: 'Marcando WhatsApp…',
          },
          {
            type: 'pause',
            ms: 450,
            caption: 'Guardando ficha…',
          },
          {
            type: 'click',
            selector: '[data-tour-id="clientes-save-btn"]',
            caption: 'Ficha guardada en práctica.',
          },
        ],
        simulate: (state, branchId) => {
          const randomDigits = String(Math.floor(1000000 + Math.random() * 8999999));
          const res = upsertCustomer(
            state,
            branchId,
            {
              name: 'Valentina Ruiz (Demo)',
              phone: `868${randomDigits}`,
              contactConsent: true,
            },
            'Modo Práctica',
          );
          return res.ok ? res.state : state;
        },
      },
      {
        tab: 'clientes',
        adminTab: 'clientes',
        selector: '.clientes-master-detail',
        title: 'Consulta historial y sellos',
        description:
          'Busca por nombre o teléfono a la izquierda; a la derecha ves cuántos combos lleva y sus órdenes.',
      },
      {
        tab: 'admin',
        adminTab: 'rifas',
        selector: '[data-tour="admin-panel"]',
        title: 'Boletos para la rifa anual',
        description:
          'Cada combo gratis canjeado y entregado suma un boleto para el sorteo.',
      },
    ],
  },
  {
    id: 'saldos-pendientes',
    scope: 'pos',
    title: 'Saldos por cobrar y folios',
    subtitle: 'Ubica encargos sin liquidar y valida transferencias.',
    badge: 'Cobranza',
    durationLabel: '4 pasos',
    steps: [
      {
        tab: 'inicio',
        adminTab: 'resumen',
        selector: '[data-tour="overview-stats"]',
        title: 'Revisa el saldo pendiente',
        description:
          'El cuadro Por cobrar se pinta en ámbar cuando hay encargos sin liquidar o transferencias sin confirmar.',
      },
      {
        tab: 'ordenes',
        adminTab: 'resumen',
        selector: '[data-tour="orders-panel"] .order-toolbar',
        title: 'Filtra órdenes pendientes',
        description:
          'Usa el filtro Por cobrar y cambia la fecha si buscas notas de días anteriores.',
      },
      {
        tab: 'ordenes',
        adminTab: 'resumen',
        selector: '.order-list',
        title: 'Lee sucursal, hora y saldo',
        description:
          'El folio empieza con LOM o TRE según sucursal; la etiqueta ámbar marca lo que falta por pagar.',
      },
      {
        tab: 'ordenes',
        adminTab: 'finanzas',
        selector: '.order-list',
        title: 'Cobra o confirma el pago',
        description:
          'Toca Cobrar saldo al entregar el encargo o confirma una transferencia desde la misma tarjeta.',
        simLabel: 'Simular cobro de saldo',
        simulate: (state, branchId) => {
          const unpaid = state.orders.find(
            (o) =>
              o.branchId === branchId &&
              state.paymentLines.filter((l) => l.orderId === o.id).length === 0 &&
              getOrderPendingCents(state, o.id) > 0,
          );
          if (unpaid) {
            const res = captureEncargoPayment(
              state,
              unpaid.id,
              [{ method: 'efectivo', amountCents: unpaid.totalCents, cashReceivedCents: unpaid.totalCents }],
              undefined,
              'Modo Práctica',
            );
            return res.ok ? res.state : state;
          }
          const pendingLine = state.paymentLines.find((l) => l.status === 'pendiente');
          if (pendingLine) {
            const res = confirmPaymentLine(state, pendingLine.id, undefined, {
              reference: 'SPEI-DEMO-901',
              actorLabel: 'Modo Práctica',
            });
            return res.ok ? res.state : state;
          }
          return state;
        },
      },
    ],
  },
  {
    id: 'caja-corte',
    scope: 'both',
    title: 'Arqueo de caja y corte',
    subtitle: 'Cuenta el efectivo, anota movimientos y cierra turno.',
    badge: 'Caja',
    durationLabel: '3 pasos',
    steps: [
      {
        tab: 'caja',
        adminTab: 'finanzas',
        selector: '[data-tour="caja-panel"]',
        adminSelector: '[data-tour-page="finanzas"]',
        title: 'Cuenta billetes y monedas',
        description:
          'Anota cuántas piezas hay de cada denominación para comparar el efectivo real contra lo esperado.',
      },
      {
        tab: 'caja',
        adminTab: 'finanzas',
        selector: '.transfer-inbox, [data-tour="caja-panel"]',
        adminSelector: '[data-tour-page="finanzas"]',
        title: 'Movimientos y transferencias',
        description:
          'Registra entradas o retiros con motivo y valida los pagos con tarjeta o transferencia.',
      },
      {
        tab: 'caja',
        adminTab: 'finanzas',
        selector: '.night-closing-card, [data-tour="caja-panel"]',
        adminSelector: '[data-tour-page="finanzas"]',
        title: 'Cierre y descarga a Excel',
        description:
          'Guarda el corte del día y descarga el reporte en Excel cuando termine el turno.',
      },
    ],
  },
];
