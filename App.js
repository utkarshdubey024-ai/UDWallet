import { supabase } from './supabase';
import 'react-native-get-random-values';
import React, { useEffect, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  ScrollView, ActivityIndicator, Alert
} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';
import { Wallet, JsonRpcProvider, formatEther, Contract, formatUnits, parseEther, parseUnits } from 'ethers';

const networks = [
  { name: 'Arbitrum One', rpc: 'https://arbitrum-one-rpc.publicnode.com', symbol: 'ETH', chainId: 42161 }
];

export default function App() {
  const [wallet, setWallet] = useState(null);
  const [network, setNetwork] = useState(networks[0]);
  const [balance, setBalance] = useState('--');
  const [loading, setLoading] = useState(false);
  const [sendAddress, setSendAddress] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [sendToken, setSendToken] = useState('ETH');
  const [sendMessage, setSendMessage] = useState('');
  const [transactionHistory, setTransactionHistory] = useState([]);
  const [supportIssue, setSupportIssue] = useState('Amount deducted, not received');
  const [supportHash, setSupportHash] = useState('');
  const [supportDetails, setSupportDetails] = useState('');
  const [supportTickets, setSupportTickets] = useState([]);

  async function refreshSupportTickets() {
    if (!wallet) {
      Alert.alert('Wallet not ready', 'Please unlock your wallet first.');
      return;
    }

    try {
      const { data: nonceData, error: nonceError } =
        await supabase.functions.invoke('rapid-action', {
          body: {
            action: 'nonce',
            wallet_address: wallet.address
          }
        });

      if (nonceError) throw nonceError;
      if (!nonceData?.message) {
        throw new Error(nonceData?.error || 'Could not get signing message');
      }

      const signature = await wallet.signMessage(nonceData.message);

      const { data, error } = await supabase.functions.invoke('rapid-action', {
        body: {
          action: 'tickets',
          wallet_address: wallet.address,
          message: nonceData.message,
          signature
        }
      });

      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      const tickets = (data?.tickets || []).map(ticket => ({
        id: ticket.ticket_code || ticket.id,
        issue: ticket.issue,
        status: ticket.status,
        admin_reply: ticket.admin_reply,
        date: ticket.created_at
      }));

      setSupportTickets(tickets);
      Alert.alert('Success', 'Your support tickets are refreshed.');

    } catch (error) {
      console.log('SUPPORT TICKETS REFRESH ERROR:', error);
      if (error.context) {
        console.log('REFRESH HTTP STATUS:', error.context.status);
        try {
          console.log('REFRESH RESPONSE BODY:', await error.context.clone().text());
        } catch (e) {
          console.log('Could not read response body:', String(e));
        }
      }
      Alert.alert(
        'Ticket Refresh Error',
        error.message || String(error)
      );
    }
  }


  const [gasEstimate, setGasEstimate] = useState('--');
  const [gasLoading, setGasLoading] = useState(false);



  useEffect(() => {
    async function restore() {
      try {
        const phrase = await SecureStore.getItemAsync('demo_wallet_phrase');
        if (phrase) setWallet(Wallet.fromPhrase(phrase));
      } catch (error) {
        console.log('Restore error:', error);
      }
    }
    restore();
  }, []);

  useEffect(() => {
    async function loadSupportTickets() {
      try {
        const saved = await SecureStore.getItemAsync('wallet_support_requests');
        if (saved) setSupportTickets(JSON.parse(saved));
      } catch (error) {
        console.log('Support tickets load error:', error);
      }
    }
    loadSupportTickets();
  }, []);

  const [tokenBalances, setTokenBalances] = useState({
    USDT: '--'
  });

  useEffect(() => {
    async function loadHistory() {
      try {
        const saved = await SecureStore.getItemAsync('wallet_transaction_history');
        if (saved) setTransactionHistory(JSON.parse(saved));
      } catch (error) {
        console.log('History load error:', error);
      }
    }
    loadHistory();
  }, []);

  async function loadTokenBalances() {
    if (!wallet) return;
    try {
      const provider = new JsonRpcProvider(network.rpc);
      const tokens = {
        USDT: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9'
      };
      const abi = [
        'function balanceOf(address) view returns (uint256)',
        'function decimals() view returns (uint8)'
      ];
      const result = {};
      for (const [symbol, address] of Object.entries(tokens)) {
        const contract = new Contract(address, abi, provider);
        const decimals = await contract.decimals();
        const amount = await contract.balanceOf(wallet.address);
        result[symbol] = Number(formatUnits(amount, decimals)).toFixed(4);
      }
      setTokenBalances(result);
    } catch (error) {
      console.log('Token balance error:', error);
    }
  }

  async function estimateGasFee() {
    if (!wallet) {
      setGasEstimate('Wallet not loaded');
      return;
    }

    if (!/^0x[a-fA-F0-9]{40}$/.test(sendAddress)) {
      setGasEstimate('Enter a valid receiver address');
      return;
    }

    if (!sendAmount || !Number.isFinite(Number(sendAmount)) || Number(sendAmount) <= 0) {
      setGasEstimate('Enter a valid amount');
      return;
    }

    if (network.name !== 'Arbitrum One' || network.chainId !== 42161 || !['ETH', 'USDT'].includes(sendToken)) {
      setGasEstimate('Native coin fee only in this version');
      return;
    }

    setGasLoading(true);
    setGasEstimate('Calculating...');

    try {
      const provider = new JsonRpcProvider(network.rpc);
      const net = await provider.getNetwork();
      if (Number(net.chainId) !== 42161) throw new Error('Wrong network');

      const feeData = await provider.getFeeData();
      const gasPrice = feeData.maxFeePerGas ?? feeData.gasPrice;
      if (!gasPrice) throw new Error('Gas price unavailable');

      let gasLimit;

      if (sendToken === 'ETH') {
        gasLimit = await provider.estimateGas({
          from: wallet.address,
          to: sendAddress,
          value: parseEther(sendAmount)
        });
      } else {
        const token = new Contract(
          '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
          ['function transfer(address to, uint256 amount) returns (bool)'],
          provider
        );
        gasLimit = await token.transfer.estimateGas(
          sendAddress,
          parseUnits(sendAmount, 6),
          { from: wallet.address }
        );
      }

      const fee = gasLimit * gasPrice;
      setGasEstimate(formatEther(fee) + ' ETH');
    } catch (error) {
      console.log('Gas estimate error:', error);
      setGasEstimate('Estimate failed: check network and amount');
    } finally {
      setGasLoading(false);
    }
  }
async function sendTestTransaction() {
  if (!wallet) {
    Alert.alert('Error', 'Wallet not loaded');
    return;
  }

  if (network.name !== 'Arbitrum Sepolia') {
    Alert.alert('Testnet Only', 'Please select Arbitrum Sepolia');
    return;
  }

  if (!/^0x[a-fA-F0-9]{40}$/.test(sendAddress)) {
    Alert.alert('Error', 'Invalid receiver address');
    return;
  }

  let value;

  try {
    value = parseEther(sendAmount);
    if (value <= 0n) throw new Error('Invalid amount');
  } catch {
    Alert.alert('Error', 'Enter a valid ETH amount');
    return;
  }

  Alert.alert(
    'Confirm Test Transaction',
    `Send ${sendAmount} ETH to ${sendAddress}?`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Confirm',
        onPress: async () => {
          try {
            setSendMessage('Sending transaction...');

            const provider = new JsonRpcProvider(network.rpc);
            const net = await provider.getNetwork();

            if (Number(net.chainId) !== 421614) {
              throw new Error('Wrong network');
            }

            const signer = wallet.connect(provider);
            const tx = await signer.sendTransaction({
              to: sendAddress,
              value
            });

            setSendMessage('Transaction submitted: ' + tx.hash);

            await tx.wait();

            const record = {
              network: network.name,
              amount: sendAmount,
              symbol: 'ETH',
              receiver: sendAddress,
              hash: tx.hash,
              date: new Date().toISOString()
            };

            const updatedHistory = [record, ...transactionHistory];
            setTransactionHistory(updatedHistory);

            try {
              await SecureStore.setItemAsync(
                'wallet_transaction_history',
                JSON.stringify(updatedHistory)
              );
            } catch (saveError) {
              console.log('History save error:', saveError);
            }

            setSendMessage('Transaction confirmed: ' + tx.hash);
            await loadBalance(network);

            Alert.alert('Success', 'Test ETH sent successfully!');
          } catch (error) {
            console.log('Send error:', error);
            setSendMessage('Transaction failed: ' + error.message);
          }
        }
      }
    ]
  );
}
  async function loadBalance(selected = network) {
    if (!wallet) return;
    setLoading(true);
    setBalance('--');
    try {
      const provider = new JsonRpcProvider(selected.rpc);
      const amount = await provider.getBalance(wallet.address);
      setBalance(Number(formatEther(amount)).toFixed(6));
    } catch (error) {
      setBalance('Connection error');
      console.log('Balance error:', error);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (wallet) loadBalance(network);
  }, [wallet, network]);

  return (
    <ScrollView style={styles.container}>
      <Text style={styles.logo}>ARB WALLET</Text>
      <Text style={styles.heading}>My Wallet</Text>

      {!wallet ? (
        <Text style={styles.warning}>
          Wallet not found. Create or restore your wallet first.
        </Text>
      ) : (
        <>
          <View style={styles.card}>
            <Text style={styles.label}>Wallet Address</Text>
            <Text selectable style={styles.address}>{wallet.address}</Text>

            <View style={{ alignItems: 'center', marginTop: 20 }}>
              <QRCode value={wallet.address} size={180} />
            </View>

            <TouchableOpacity
              style={styles.network}
              onPress={async () => {
                await Clipboard.setStringAsync(wallet.address);
                Alert.alert('Success', 'Wallet address copied!');
              }}
            >
              <Text style={styles.networkText}>Copy Address</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.heading}>Select Network</Text>

          {networks.map(item => (
            <TouchableOpacity
              key={item.name}
              style={[
                styles.network,
                network.name === item.name && styles.selected
              ]}
              onPress={() => setNetwork(item)}
            >
              <Text style={styles.networkText}>{item.name}</Text>
              <Text style={styles.symbol}>{item.symbol}</Text>
            </TouchableOpacity>
          ))}

          <View style={styles.card}>
            <Text style={styles.label}>{network.name} Balance</Text>
            {loading ? (
              <ActivityIndicator color="#55A7FF" />
            ) : (
              <Text style={styles.balance}>{balance} {network.symbol}</Text>
            )}
            <TouchableOpacity
              style={styles.button}
onPress={() => {
  loadBalance();
  loadTokenBalances();
}}            >
              <Text style={styles.buttonText}>Refresh Balance</Text>
            </TouchableOpacity>
            <Text style={styles.label}>Token Balances</Text>
            <Text style={styles.networkText}>USDT: {tokenBalances.USDT}</Text>
            
          </View>

          <Text style={styles.heading}>Send Crypto</Text>
          <View style={styles.card}>
            <Text style={styles.label}>Select Token</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {['ETH', 'USDT'].map(token => (
                <TouchableOpacity
                  key={token}
                  style={[styles.network, sendToken === token && styles.selected]}
                  onPress={() => setSendToken(token)}
                >
                  <Text style={styles.networkText}>{token}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.label}>Receiver Wallet Address</Text>
            <TextInput
              style={styles.input}
              placeholder="0x..."
              placeholderTextColor="#8293A8"
              value={sendAddress}
              onChangeText={setSendAddress}
              autoCapitalize="none"
            />

            <Text style={styles.label}>Amount</Text>
            <TextInput
              style={styles.input}
              placeholder="Enter amount"
              placeholderTextColor="#8293A8"
              value={sendAmount}
              onChangeText={setSendAmount}
              keyboardType="decimal-pad"
            />

            <TouchableOpacity
              style={styles.button}
              onPress={() => {
                if (!/^0x[a-fA-F0-9]{40}$/.test(sendAddress)) {
                  setSendMessage('Please enter a valid wallet address.');
                } else if (!sendAmount || !Number.isFinite(Number(sendAmount)) || Number(sendAmount) <= 0) {
                  setSendMessage('Please enter a valid amount.');
                } else {
                  setSendMessage('Preview only: No crypto has been sent.');
                }
              }}
            >
              <Text style={styles.buttonText}>Review Send</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.button}
              onPress={sendTestTransaction}
            >
              <Text style={styles.buttonText}>
                Send Test ETH
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.button}
              onPress={estimateGasFee}
              disabled={gasLoading}
            >
              <Text style={styles.buttonText}>
                {gasLoading ? 'Calculating...' : 'Estimate Gas Fee'}
              </Text>
            </TouchableOpacity>

            <Text style={styles.networkText}>
              Estimated Fee: {gasEstimate} {gasLoading ? '(Please wait)' : ''}
            </Text>

            <Text style={styles.warning}>{sendMessage}</Text>
          </View>
        </>
      )}

      <View style={styles.card}>
        <Text style={styles.heading}>Transaction History</Text>
        {transactionHistory.length === 0 ? (
          <Text style={styles.label}>No saved transactions yet.</Text>
        ) : (
          transactionHistory.map((item, index) => (
            <View key={item.hash || index} style={{ marginBottom: 18 }}>
              <Text style={styles.networkText}>
                Sent: {item.amount} {item.symbol}
              </Text>
              <Text style={styles.label}>Network: {item.network}</Text>
              <Text selectable style={styles.label}>
                To: {item.receiver}
              </Text>
              <Text selectable style={styles.label}>
                Hash: {item.hash}
              </Text>
              <Text style={styles.label}>
                Date: {new Date(item.date).toLocaleString()}
              </Text>
            </View>
          ))
        )}
      </View>


      <View style={styles.card}>
        <Text style={styles.heading}>Customer Support</Text>

        <Text style={styles.label}>Select your problem</Text>
        {[
          'Amount deducted, not received',
          'Transaction pending',
          'Transaction failed',
          'Wrong address',
          'Refund or payment issue',
          'Other problem'
        ].map(issue => (
          <TouchableOpacity
            key={issue}
            style={[styles.network, supportIssue === issue && styles.selected]}
            onPress={() => setSupportIssue(issue)}
          >
            <Text style={styles.networkText}>{issue}</Text>
          </TouchableOpacity>
        ))}

        <Text style={styles.label}>Transaction Hash (optional)</Text>
        <TextInput
          style={styles.input}
          placeholder="Paste transaction hash"
          placeholderTextColor="#8293A8"
          value={supportHash}
          onChangeText={setSupportHash}
          autoCapitalize="none"
        />

        <Text style={styles.label}>Describe your problem</Text>
        <TextInput
          style={[styles.input, { minHeight: 90, textAlignVertical: 'top' }]}
          placeholder="Write your problem here"
          placeholderTextColor="#8293A8"
          value={supportDetails}
          onChangeText={setSupportDetails}
          multiline
        />

        <TouchableOpacity
          style={styles.button}
          onPress={async () => {
            if (!supportDetails.trim()) {
              Alert.alert('Details required', 'Please describe your problem.');
              return;
            }

            try {
              const old = await SecureStore.getItemAsync('wallet_support_requests');
              const tickets = old ? JSON.parse(old) : [];

              const ticket = {
                id: 'UD-' + Date.now(),
                issue: supportIssue,
                hash: supportHash.trim(),
                details: supportDetails.trim(),
                date: new Date().toISOString(),
                status: 'Open'
              };

              const { error } = await supabase
                .from('support_tickets')
                .insert([{
                  ticket_code: ticket.id,
                  wallet_address: wallet.address,
                  network: network.name,
                  transaction_hash: supportHash.trim(),
                  issue: supportIssue,
                  details: supportDetails.trim(),
                  status: 'Open'
                }]);

              if (error) throw error;

              const updatedTickets = [ticket, ...tickets];

              await SecureStore.setItemAsync(
                'wallet_support_requests',
                JSON.stringify(updatedTickets)
              );

              setSupportTickets(updatedTickets);

              Alert.alert('Success', 'Support Ticket submitted. Ticket ID: ' + ticket.id);

              setSupportHash('');
              setSupportDetails('');

            } catch (error) {
              console.log('SUPPORT TICKET ERROR:', error);
              Alert.alert('Support Ticket Error', error.message || String(error));
            }
          }}
        >
          <Text style={styles.buttonText}>Save Support Request</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.card}>
        <Text style={styles.heading}>My Support Tickets</Text>
        <TouchableOpacity
          style={styles.button}
          onPress={refreshSupportTickets}
        >
          <Text style={styles.buttonText}>Refresh My Tickets</Text>
        </TouchableOpacity>
        {supportTickets.length === 0 ? (
          <Text style={styles.label}>No support tickets yet.</Text>
        ) : (
          supportTickets.map(ticket => (
            <View key={ticket.id} style={{ marginBottom: 18 }}>
              <Text style={styles.networkText}>Ticket: {ticket.id}</Text>
              <Text style={styles.label}>Issue: {ticket.issue}</Text>
              <Text style={styles.label}>Status: {ticket.status}</Text>
              <Text style={styles.label}>
                Date: {ticket.date ? new Date(ticket.date).toLocaleString() : 'Not available'}
              </Text>
              <Text style={styles.label}>
                Admin Reply: {ticket.admin_reply || 'No reply yet.'}
              </Text>
            </View>
          ))
        )}
      </View>

      <Text style={styles.warning}>
        Only native coin balance is shown. Token balances are not included yet.
      </Text>
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#081426', padding: 22, paddingTop: 60 },
  logo: { color: '#55A7FF', fontSize: 27, fontWeight: 'bold' },
  heading: { color: 'white', fontSize: 21, fontWeight: 'bold', marginTop: 28, marginBottom: 14 },
  card: { backgroundColor: '#172A43', padding: 18, borderRadius: 14, marginTop: 16 },
  label: { color: '#9EB1C8', marginBottom: 10 },
  address: { color: '#55D6BE', fontSize: 13 },
  network: { backgroundColor: '#172A43', padding: 17, borderRadius: 12, marginBottom: 10, flexDirection: 'row', justifyContent: 'space-between' },
  selected: { borderWidth: 1, borderColor: '#55A7FF' },
  networkText: { color: 'white', fontSize: 16 },
  symbol: { color: '#55D6BE' },
  balance: { color: 'white', fontSize: 25, fontWeight: 'bold' },
  button: { backgroundColor: '#287BFF', padding: 15, borderRadius: 10, marginTop: 18, alignItems: 'center' },
  buttonText: { color: 'white', fontWeight: 'bold' },
  warning: { color: '#FFB45B', marginTop: 22, marginBottom: 30 }
});
