import * as React from 'react'
import { Section, Text } from '@react-email/components'

export const BrandHeader = () => (
  <Section style={wrap}>
    <Text style={name}>Medical QBank</Text>
  </Section>
)

const wrap = { textAlign: 'center' as const, padding: '4px 0 18px' }
const name = {
  fontSize: '20px',
  fontWeight: 'bold' as const,
  color: '#1e3a8a',
  margin: '0',
  textAlign: 'center' as const,
  letterSpacing: '-0.02em',
}
