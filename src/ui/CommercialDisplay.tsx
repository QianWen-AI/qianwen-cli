import React from 'react';
import { Box, Text } from 'ink';
import { useTerminalSize } from './useTerminalSize.js';
import {
  commercialOutputLines,
  commercialNoteLines,
  type CommercialOutputSpec,
} from './commercialOutput.js';
import { SHANGHAI_TIME_NOTE } from '../utils/date.js';

export function ShanghaiTimeNote({ width }: { width?: number }) {
  const { columns } = useTerminalSize();
  return (
    <Box flexDirection="column" marginTop={1}>
      {commercialNoteLines([SHANGHAI_TIME_NOTE], width ?? columns).map((line, index) => (
        <Text key={index}>{line}</Text>
      ))}
    </Box>
  );
}

export function CommercialOutput({ spec, width }: { spec: CommercialOutputSpec; width?: number }) {
  const { columns } = useTerminalSize();
  const available = width ?? columns;
  return (
    <Box flexDirection="column" width={available}>
      {commercialOutputLines(spec, available, true).map((line, index) => (
        <Text key={index} wrap="truncate-end">
          {line || ' '}
        </Text>
      ))}
    </Box>
  );
}
