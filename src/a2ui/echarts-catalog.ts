import { z } from 'zod';
import { Catalog } from '@a2ui/web_core/v0_9';
import { createBinderlessComponentImplementation, type ReactComponentImplementation } from '@a2ui/react/v0_9';
import ReactECharts from 'echarts-for-react';
import { createElement } from 'react';

const EChartsPanelApi = {
  name: 'EChartsPanel',
  schema: z.object({
    option: z.record(z.any()),
    height: z.string().optional(),
  }),
};

export const EChartsPanel: ReactComponentImplementation =
  createBinderlessComponentImplementation(EChartsPanelApi, ({ context }) => {
    const { option, height } = context.componentModel.properties as {
      option: Record<string, any>;
      height?: string;
    };

    return createElement(ReactECharts, {
      option: {
        backgroundColor: 'transparent',
        ...option,
      },
      style: { height: height ?? '100%', width: '100%' },
      opts: { renderer: 'canvas' },
      theme: 'dark',
    });
  });

export const controlRoomCatalog = new Catalog<ReactComponentImplementation>(
  'control-room-catalog',
  [EChartsPanel],
);
