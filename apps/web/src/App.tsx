import { Link, Route, Routes } from 'react-router';
import { Layout } from './layout';
import { Account, Audit, Integration, Users } from './pages/Admin';
import { Customers } from './pages/Customers';
import { Dashboard } from './pages/Dashboard';
import { ItemDetail, Inventory, Trace } from './pages/Inventory';
import { OrderForm } from './pages/OrderForm';
import { ImportOrders, OrderDetail, Orders } from './pages/Orders';
import { Planning, Production, ProductionDetail, Purchasing } from './pages/Operations';
import { Empty, Page } from './ui';

const NotFound = () => (
  <Page title="Page not found">
    <Empty>
      That address does not exist. <Link to="/">Go to the dashboard</Link>
    </Empty>
  </Page>
);

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="orders" element={<Orders />} />
        <Route path="orders/new" element={<OrderForm />} />
        <Route path="orders/import" element={<ImportOrders />} />
        <Route path="orders/:id" element={<OrderDetail />} />
        <Route path="orders/:id/edit" element={<OrderForm />} />
        <Route path="customers" element={<Customers />} />
        <Route path="inventory" element={<Inventory />} />
        <Route path="inventory/:id" element={<ItemDetail />} />
        <Route path="trace" element={<Trace />} />
        <Route path="production" element={<Production />} />
        <Route path="production/:id" element={<ProductionDetail />} />
        <Route path="purchasing" element={<Purchasing />} />
        <Route path="planning" element={<Planning />} />
        <Route path="integration" element={<Integration />} />
        <Route path="users" element={<Users />} />
        <Route path="audit" element={<Audit />} />
        <Route path="account" element={<Account />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
