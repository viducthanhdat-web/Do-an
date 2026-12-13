import { useEffect, useState } from 'react';
import { FirebaseProvider, useAuth } from './lib/FirebaseProvider';
import { Layout } from './components/Layout';
import { Marketplace } from './components/Marketplace';
import { PostItem } from './components/PostItem';
import { ItemDetail } from './components/ItemDetail';
import { MyHolds } from './components/MyHolds';
import { MyItems } from './components/MyItems';
import { AdminDashboard } from './components/AdminDashboard';
import { Messages } from './components/Messages';
import { SavedItems } from './components/SavedItems';
import { hasStaffAccess, ItemDoc } from './types/schema';
import { AnimatePresence } from 'motion/react';

function AppContent() {
  const [activeTab, setActiveTab] = useState('marketplace');
  const [selectedItem, setSelectedItem] = useState<ItemDoc | null>(null);
  const [selectedHoldChatId, setSelectedHoldChatId] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<ItemDoc | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const { profile, loading } = useAuth();
  const canAccessStaffPanel = hasStaffAccess(profile);

  useEffect(() => {
    if (
      !loading &&
      ((activeTab === 'admin' && !canAccessStaffPanel) ||
        (activeTab === 'messages' && !profile) ||
        (profile?.role !== 'student' &&
          (activeTab === 'my-items' ||
            activeTab === 'my-holds' ||
            activeTab === 'saved-items' ||
            activeTab === 'post')))
    ) {
      setActiveTab('marketplace');
    }
  }, [loading, activeTab, canAccessStaffPanel, profile]);

  const handleSetActiveTab = (tab: string) => {
    if (tab === 'messages' && !profile) return;
    if (
      (tab === 'post' || tab === 'my-items' || tab === 'my-holds' || tab === 'saved-items') &&
      profile?.role !== 'student'
    ) return;
    if (tab !== 'post' || activeTab !== 'post') {
      setEditingItem(null);
    }
    setActiveTab(tab);
  };

  if (loading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-white">
        <div className="flex flex-col items-center gap-4">
          <div className="w-12 h-12 border-4 border-slate-900 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-bold text-slate-900 uppercase tracking-widest animate-pulse">
            Đang tải hệ thống UniExchange...
          </p>
        </div>
      </div>
    );
  }

  return (
    <Layout activeTab={activeTab} setActiveTab={handleSetActiveTab} loginOpen={loginOpen} onLoginOpenChange={setLoginOpen}>
      <AnimatePresence mode="wait">
        {activeTab === 'marketplace' && (
          <Marketplace key="marketplace" onSelectItem={setSelectedItem} />
        )}
        {activeTab === 'post' && (
          <PostItem
            key={editingItem ? `post-edit-${editingItem.id}` : 'post-new'}
            editingItem={editingItem}
            onCancel={() => {
              setEditingItem(null);
              handleSetActiveTab(editingItem ? 'my-items' : 'marketplace');
            }}
            onSuccess={() => {
              setEditingItem(null);
              handleSetActiveTab('my-items');
            }}
          />
        )}
        {activeTab === 'messages' && (
          <Messages
            key="messages"
            selectedHoldChatId={selectedHoldChatId}
            onHoldChatSelect={setSelectedHoldChatId}
          />
        )}
        {activeTab === 'my-holds' && (
          <MyHolds
            key="my-holds"
            onOpenChat={(holdId) => {
              setSelectedHoldChatId(holdId);
              handleSetActiveTab('messages');
            }}
          />
        )}
        {activeTab === 'my-items' && (
          <MyItems
            key="my-items"
            onEditItem={(item) => {
              setEditingItem(item);
              handleSetActiveTab('post');
            }}
          />
        )}
        {activeTab === 'saved-items' && (
          <SavedItems key="saved-items" onSelectItem={setSelectedItem} />
        )}
        {activeTab === 'admin' && <AdminDashboard key="admin" />}
      </AnimatePresence>

      <AnimatePresence>
        {selectedItem && (
          <ItemDetail
            item={selectedItem}
            onClose={() => setSelectedItem(null)}
            onViewMyHolds={() => {
              setSelectedItem(null);
              handleSetActiveTab('my-holds');
            }}
          />
        )}
      </AnimatePresence>
    </Layout>
  );
}

export default function App() {
  return (
    <FirebaseProvider>
      <AppContent />
    </FirebaseProvider>
  );
}
