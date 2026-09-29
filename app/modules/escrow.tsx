import { router } from 'expo-router';
import { ArrowRight, ArrowRightLeft, Plus, Shield, X } from 'lucide-react-native';
import React, { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../../components/ui/Button';
import Card from '../../components/ui/Card';
import Input from '../../components/ui/Input';
import { colors } from '../../constants/colors';
import { useWalletUi } from '@/components/solana/use-wallet-ui';
import {
  type EscrowOffer,
  useCancelEscrow,
  useGetEscrowLedger,
  useMakeEscrow,
  useTakeEscrow,
} from '@/hooks/use-escrow';
import { lamportsToSol } from '@/hooks/program-helpers';

const EscrowScreen = () => {
  const [isCreating, setIsCreating] = useState(false);
  const [newEscrow, setNewEscrow] = useState({
    offerAmount: '',
    requestAmount: '',
  });
  const { account } = useWalletUi();

  const ledger = useGetEscrowLedger();
  const makeEscrow = useMakeEscrow();
  const takeEscrow = useTakeEscrow();
  const cancelEscrow = useCancelEscrow();

  const offers: EscrowOffer[] = ledger.data ?? [];

  const handleBack = () => {
    router.back();
  };

  const handleCreateEscrow = () => {
    const offerSol = parseFloat(newEscrow.offerAmount) || 0;
    const requestSol = parseFloat(newEscrow.requestAmount) || 0;
    if (offerSol <= 0 || requestSol <= 0) return;

    makeEscrow
      .mutateAsync({ offerSol, requestSol })
      .then(({ signature }) => {
        console.log(`Escrow created: ${signature}`);
        setNewEscrow({ offerAmount: '', requestAmount: '' });
        setIsCreating(false);
      })
      .catch((err) => console.log('Escrow creation failed', err));
  };

  const handleTake = (offer: EscrowOffer) => {
    takeEscrow
      .mutateAsync(offer)
      .then(({ signature }) => console.log(`Swap executed: ${signature}`))
      .catch((err) => console.log('Take failed', err));
  };

  const handleCancel = (offer: EscrowOffer) => {
    cancelEscrow
      .mutateAsync(offer)
      .then(({ signature }) => console.log(`Escrow cancelled: ${signature}`))
      .catch((err) => console.log('Cancel failed', err));
  };

  const shortKey = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;

  const renderEscrowCard = ({ item }: { item: EscrowOffer }) => {
    const isOwnOffer = account ? item.maker.equals(account.publicKey) : false;
    const pending = takeEscrow.isPending || cancelEscrow.isPending;

    return (
      <Card variant="default" size="medium" style={styles.escrowCard}>
        {/* Header */}
        <View style={styles.cardHeader}>
          <Text style={styles.makerText}>MAKER: {shortKey(item.maker.toBase58())}</Text>
          <Text style={styles.statusText}>{isOwnOffer ? 'YOURS' : 'PENDING'}</Text>
        </View>

        {/* Content */}
        <View style={styles.cardContent}>
          <View style={styles.lockedSection}>
            <Text style={styles.sectionLabel}>LOCKED</Text>
            <Text style={styles.amountText}>{lamportsToSol(item.offerLamports)}</Text>
            <Text style={styles.symbolBadge}>SOL</Text>
          </View>

          <View style={styles.swapArrowContainer}>
            <View style={styles.swapLine} />
            <View style={styles.swapArrowContainer}>
              <ArrowRightLeft size={14} color={colors.redAccent} style={styles.swapArrow} />
            </View>
          </View>

          <View style={styles.requestSection}>
            <Text style={styles.sectionLabel}>REQ</Text>
            <Text style={[styles.amountText, { color: colors.redAccent }]}>
              {lamportsToSol(item.requestLamports)}
            </Text>
            <Text style={[styles.symbolBadge, { backgroundColor: colors.redAccentO10 }]}>SOL</Text>
          </View>
        </View>

        {/* Action Button */}
        <TouchableOpacity
          style={styles.actionButton}
          onPress={() => (isOwnOffer ? handleCancel(item) : handleTake(item))}
          disabled={pending}
        >
          {isOwnOffer ? (
            <X size={16} color={colors.text} />
          ) : (
            <Shield size={16} color={colors.text} />
          )}
          <Text style={styles.actionButtonText}>
            {pending
              ? 'SIGNING…'
              : isOwnOffer
                ? 'Cancel & Reclaim'
                : 'Sign & Execute Swap'}
          </Text>
        </TouchableOpacity>
      </Card>
    );
  };

  const renderNewEscrowForm = () => (
    <Card variant="default" size="large" style={styles.newEscrowCard}>
      <View style={styles.newEscrowHeader}>
        <View style={styles.newEscrowTitleContainer}>
          <Text style={styles.newEscrowTitle}>NEW CONTRACT</Text>
        </View>
        <TouchableOpacity onPress={() => setIsCreating(false)}>
          <X size={20} color={colors.redAccent} />
        </TouchableOpacity>
      </View>

      <View style={styles.escrowForm}>
        <View style={styles.escrowFormRow}>
          <View style={styles.escrowFormField}>
            <Text style={styles.escrowFormLabel}>YOU OFFER (SOL)</Text>
            <Input
              size="medium"
              variant="default"
              placeholder="0.00"
              value={newEscrow.offerAmount}
              onChangeText={(text) => setNewEscrow(prev => ({ ...prev, offerAmount: text }))}
              keyboardType="decimal-pad"
              style={styles.escrowInput}
            />
          </View>

          <View style={styles.escrowFormField}>
            <Text style={[styles.escrowFormLabel, { color: colors.redAccent }]}>YOU WANT (SOL)</Text>
            <Input
              size="medium"
              variant="accent"
              placeholder="0.00"
              value={newEscrow.requestAmount}
              onChangeText={(text) => setNewEscrow(prev => ({ ...prev, requestAmount: text }))}
              keyboardType="decimal-pad"
              style={styles.escrowInput}
            />
          </View>
        </View>

        <Button
          title={makeEscrow.isPending ? 'SIGNING…' : 'Mint Escrow Account'}
          variant="secondary"
          size="medium"
          uppercase={true}
          onPress={handleCreateEscrow}
          disabled={!account || makeEscrow.isPending}
        />
      </View>
    </Card>
  );

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView style={styles.scrollView} showsVerticalScrollIndicator={false}>
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity onPress={handleBack} style={styles.backButton}>
            <ArrowRight size={20} color={colors.redAccent} style={styles.backArrow} />
            <Text style={styles.backButtonText}>EXIT</Text>
          </TouchableOpacity>
          <View style={styles.statusIndicator}>
            <View style={[styles.statusDot, { backgroundColor: colors.redAccent }]} />
            <Text style={styles.statusText}>ATOMIC_SWAP_V1</Text>
          </View>
        </View>

        {/* Create New Escrow Button */}
        {!isCreating ? (
          <View style={styles.createButtonContainer}>
            <Button
              title="Initialize New Escrow"
              variant="accent"
              size="large"
              uppercase={true}
              tracking="widest"
              onPress={() => setIsCreating(true)}
              icon={<Plus size={24} strokeWidth={3} />}
            />
          </View>
        ) : (
          renderNewEscrowForm()
        )}

        {/* Ledger Section */}
        <View style={styles.ledgerSection}>
          <View style={styles.ledgerHeader}>
            <Text style={styles.ledgerTitle}>PUBLIC LEDGER</Text>
            <Text style={styles.ledgerCount}>
              {ledger.isLoading ? 'LOADING…' : `${offers.length} ORDERS ACTIVE`}
            </Text>
          </View>

          <View style={styles.escrowList}>
            {ledger.isLoading && <ActivityIndicator />}
            {!ledger.isLoading && offers.length === 0 && (
              <Text style={styles.emptyLedger}>NO OPEN OFFERS — MINT THE FIRST ONE</Text>
            )}
            {offers.map((item) => renderEscrowCard({ item }))}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollView: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    marginBottom: 24,
  },
  backButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.redAccentO10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginLeft: -8,
  },
  backArrow: {
    transform: [{ rotate: '180deg' }],
  },
  backButtonText: {
    fontFamily: 'monospace',
    fontSize: 14,
    color: colors.redAccent,
    fontWeight: '700',
    letterSpacing: 0.1,
    textTransform: 'uppercase',
  },
  statusIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusText: {
    fontFamily: 'monospace',
    fontSize: 12,
    color: colors.text,
    fontWeight: '700',
    letterSpacing: 0.1,
    textTransform: 'uppercase',
  },

  // Create Button
  createButtonContainer: {
    marginBottom: 24,
    paddingHorizontal: 24,
  },

  // New Escrow Form
  newEscrowCard: {
    marginBottom: 16,
  },
  newEscrowHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  newEscrowTitleContainer: {
    flex: 1,
  },
  newEscrowTitle: {
    fontFamily: 'SpaceGrotesk_600SemiBold',
    fontSize: 20,
    color: colors.text,
  },
  escrowForm: {
    gap: 16,
  },
  escrowFormRow: {
    flexDirection: 'row',
    gap: 16,
  },
  escrowFormField: {
    flex: 1,
  },
  escrowFormLabel: {
    fontFamily: 'monospace',
    fontSize: 10,
    color: colors.text,
    fontWeight: '700',
    letterSpacing: 0.1,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  escrowInput: {
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
    backgroundColor: colors.blueDarkO5,
    fontSize: 20,
  },

  // Escrow Cards
  escrowCard: {
    marginBottom: 16,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 8,
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
    backgroundColor: colors.blueDarkO5,
  },
  makerText: {
    fontFamily: 'monospace',
    fontSize: 10,
    color: colors.text,
    fontWeight: '700',
    letterSpacing: 0.1,
    textTransform: 'uppercase',
  },
  cardContent: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 16,
  },
  lockedSection: {
    flex: 1,
    alignItems: 'center',
  },
  sectionLabel: {
    fontFamily: 'monospace',
    fontSize: 10,
    color: colors.text,
    opacity: 0.6,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  amountText: {
    fontFamily: 'Archivo_900Black',
    fontSize: 24,
    color: colors.text,
  },
  symbolBadge: {
    backgroundColor: colors.blueLightO20,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
  },
  swapArrowContainer: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    transform: [{ rotate: '-45deg' }],
  },
  swapArrow: {
    transform: [{ rotate: '45deg' }],
  },
  swapLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 16,
    width: 1,
    backgroundColor: colors.blueDarkO20,
    zIndex: 0,
  },
  requestSection: {
    flex: 1,
    alignItems: 'center',
  },
  actionButton: {
    width: '100%',
    borderTopWidth: 2,
    borderTopColor: colors.border,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  actionButtonText: {
    fontFamily: 'SpaceGrotesk_700Bold',
    fontSize: 14,
    color: colors.text,
    letterSpacing: 0.1,
    textTransform: 'uppercase',
  },

  // Ledger Section
  ledgerSection: {
    flex: 1,
    paddingHorizontal: 24,
  },
  ledgerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
    paddingBottom: 8,
    marginBottom: 16,
  },
  ledgerTitle: {
    fontFamily: 'SpaceGrotesk_600SemiBold',
    fontSize: 24,
    color: colors.text,
  },
  ledgerCount: {
    fontFamily: 'monospace',
    fontSize: 12,
    color: colors.text,
    opacity: 0.6,
    letterSpacing: 0.1,
    textTransform: 'uppercase',
  },
  escrowList: {
    paddingBottom: 100, // Space for bottom navigation
  },
  emptyLedger: {
    fontFamily: 'monospace',
    fontSize: 12,
    color: colors.text,
    opacity: 0.5,
    letterSpacing: 0.1,
    textTransform: 'uppercase',
    textAlign: 'center',
    paddingVertical: 32,
  },
});

export default EscrowScreen;