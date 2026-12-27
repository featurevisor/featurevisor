import { CityField } from './components/CityField'
import { SchemaForm } from './components/SchemaForm'

const components = { 'deliveryAddress.city': CityField }

export function Checkout({ onSubmit }) {
  return (
    <SchemaForm
      schemaKey="checkout"
      components={components}
      onSubmit={onSubmit}
    />
  )
}
