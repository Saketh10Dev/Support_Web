import { fetchHealth, rememberInteraction, suggestReply } from "./api.js";
import { getSupabaseClient, isSupportAgent } from "./supabase.js";
import { state } from "./state.js";
import { escapeHtml, formatTime, setDisabled, setText } from "./render.js";

const $ = id => document.getElementById(id);
const CONVERSATION_FILTER_KEY = "orbitdesk-filter";
const TONE_KEY = "orbitdesk-tone";
let supabase;
let activeId = null;
let activeFilter = localStorage.getItem(CONVERSATION_FILTER_KEY) || "all";
let suggestionVersion = 0;
let suggestionController;
let sendingMessage = false;
let toastTimer;
let realtimeChannel;
const suggestionCache = new Map();
const noteDrafts = new Map();

function current() {
  return state.conversations[activeId] || null;
}

function initials(name) {
  return String(name || "Customer")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part[0] || "")
    .join("")
    .toUpperCase() || "C";
}

function lastMessage(conversation) {
  const messages = conversation?.messages || [];
  return messages.at(-1)?.text || "No messages yet";
}

function latestCustomerMessage(conversation) {
  return [...(conversation?.messages || [])]
    .reverse()
    .find(message => message.from === "customer");
}

function renderCustomerFlags(conversation) {
  const flags = [
    conversation.sentiment,
    conversation.urgency && conversation.urgency !== "Normal"
      ? `${conversation.urgency} urgency`
      : ""
  ].filter(Boolean);
  setText("customerTag", flags.length ? flags.join(" · ").toUpperCase() : "CUSTOMER");
}

function toast(message, type = "error") {
  const element = $("toast");
  element.textContent = message;
  element.className = `toast visible ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("visible"), 4200);
}

function showLogin(message = "") {
  $("appShell").hidden = true;
  $("loginPage").hidden = false;
  $("loginError").textContent = message;
}

function showWorkspace(user) {
  $("loginPage").hidden = true;
  $("appShell").hidden = false;
  setText("agentName", user.user_metadata?.full_name || user.email || "Support agent");
}

function renderList() {
  const list = $("conversationList");
  const query = $("searchInput").value.trim().toLowerCase();
  const conversations = Object.values(state.conversations);
  const entries = conversations
    .filter(conversation => activeFilter === "all" ||
      (activeFilter === "open" && !conversation.resolved) ||
      (activeFilter === "resolved" && conversation.resolved))
    .filter(conversation => [
      conversation.name,
      conversation.email,
      conversation.ticket,
      conversation.category || "",
      lastMessage(conversation)
    ].join(" ").toLowerCase().includes(query))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (!entries.length) {
    list.innerHTML = `<div class="empty-list">${conversations.length
      ? "No conversations match this view."
      : "Your inbox is empty. Create a conversation to get started."}</div>`;
  } else {
    list.innerHTML = entries.map(conversation => `
      <button class="conversation-item ${conversation.id === activeId ? "active" : ""}"
        data-id="${escapeHtml(conversation.id)}" type="button"
        aria-current="${conversation.id === activeId ? "true" : "false"}">
        <span class="conversation-top">
          <span class="mini-avatar">${escapeHtml(conversation.initials)}</span>
          <span class="conversation-name">${escapeHtml(conversation.name)}</span>
          <span class="conversation-time">${escapeHtml(conversation.lastTime)}</span>
          ${conversation.unread ? '<i class="unread-dot" aria-label="Unread"></i>' : ""}
        </span>
        <span class="conversation-preview">${escapeHtml(lastMessage(conversation))}</span>
        <span class="conversation-meta">
          <span class="conversation-kind">${escapeHtml(conversation.category || "Unclassified")}</span>
          <span class="list-status ${conversation.resolved ? "resolved" : ""}">
            ${conversation.resolved ? "Resolved" : escapeHtml(conversation.priority)}
          </span>
        </span>
      </button>
    `).join("");
  }

  list.querySelectorAll("[data-id]").forEach(button => {
    button.addEventListener("click", () => selectConversation(button.dataset.id));
  });

  const unreadCount = conversations.filter(conversation => conversation.unread).length;
  setText("inboxCount", unreadCount);
  setText("totalConversations", conversations.length);
  setText("conversationSummary", `${conversations.length} conversations · ${unreadCount} unread`);
}

function selectConversation(id) {
  if (!state.conversations[id]) return;
  if ($("internalNote") && activeId) noteDrafts.set(activeId, $("internalNote").value);
  activeId = id;
  const conversation = current();
  conversation.unread = false;
  $("messageInput").value = "";
  closeDetailsDrawer();
  renderList();
  renderConversation();
  renderDashboard();
}

function renderConversation() {
  const conversation = current();
  if (!conversation) {
    $("messages").innerHTML = '<div class="empty-list">Select a conversation to view its messages.</div>';
    $("activityList").innerHTML = '<p class="memory-empty">No activity yet.</p>';
    $("messageInput").disabled = true;
    $("useSuggestion").disabled = true;
    setText("suggestionText", "Select a conversation to generate a reply.");
    setText("memoryUsed", "");
    $("memoryList").innerHTML = '<p class="memory-empty">No conversation selected.</p>';
    return;
  }

  setText("headerAvatar", conversation.initials);
  setText("profileAvatar", conversation.initials);
  setText("headerName", conversation.name);
  setText("headerSub", `${conversation.email} · Support conversation`);
  setText("profileName", conversation.name);
  setText("profileEmail", conversation.email);
  renderCustomerFlags(conversation);
  setText("customerSince", conversation.customerSince);
  setText("totalOrders", "—");
  setText("lifetimeValue", "—");
  setText("ticketId", conversation.ticket);
  setText("orderNumber", "No order linked");
  setText("orderStatus", "—");
  setText("productName", "No order connected");
  setText("productDescription", "Order integration is not configured");
  setText("productPrice", "—");
  setText("deliveryNote", "Connect an order source to view verified order details.");
  $("trackingFill").style.width = "0%";
  $("prioritySelect").value = conversation.priority;
  setText("resolveBtn", conversation.resolved ? "Reopen ticket" : "Resolve ticket");
  $("resolveBtn").classList.toggle("reopen", conversation.resolved);
  $("ticketStatus").innerHTML = `<span class="status-dot" aria-hidden="true"></span>${conversation.resolved ? "Resolved" : "Open"}`;
  $("ticketStatus").classList.toggle("resolved", conversation.resolved);
  $("messageInput").disabled = conversation.resolved;
  $("messageInput").placeholder = conversation.resolved
    ? "Reopen this ticket to reply..."
    : "Write a reply...";
  $("messages").innerHTML = `
    <div class="date-divider"><span>Conversation history</span></div>
    ${conversation.messages.length ? conversation.messages.map(message => {
      const incoming = message.from === "customer";
      return `
        <div class="message-row ${incoming ? "incoming" : "outgoing"}">
          ${incoming ? `<div class="avatar message-avatar">${escapeHtml(conversation.initials)}</div>` : ""}
          <div class="message-content">
            <div class="message-meta ${incoming ? "" : "right"}">
              <strong>${incoming ? escapeHtml(conversation.name) : "You"}</strong>
              <span>${escapeHtml(message.time)}</span>
            </div>
            <div class="bubble ${incoming ? "" : "agent-bubble"}">${escapeHtml(message.text)}</div>
          </div>
          ${incoming ? "" : '<div class="agent-avatar message-avatar agent">SA</div>'}
        </div>`;
    }).join("") : '<p class="memory-empty">No messages in this conversation yet.</p>'}
  `;

  const recentActivity = conversation.messages.slice(-4).reverse();
  $("activityList").innerHTML = recentActivity.length
    ? recentActivity.map(message => `
        <div class="activity-item">
          <span class="activity-icon" aria-hidden="true">
            ${message.from === "agent"
              ? '<svg viewBox="0 0 24 24"><path d="M7 17 17 7M8 7h9v9" /></svg>'
              : '<svg viewBox="0 0 24 24"><path d="M4 6h16v12H4zM4 7l8 6 8-6" /></svg>'}
          </span>
          <div>
            <strong>${message.from === "agent" ? "Agent reply" : "Customer message"}</strong>
            <small>${escapeHtml(message.time)}</small>
          </div>
        </div>`).join("")
    : '<p class="memory-empty">No activity yet.</p>';

  $("internalNote").value = noteDrafts.get(conversation.id) ?? conversation.note;
  setText("noteFeedback", "");
  $("messages").scrollTop = $("messages").scrollHeight;
  updateSuggestion();
}

function renderMetrics() {
  const conversations = Object.values(state.conversations);
  const open = conversations.filter(item => !item.resolved);
  const waiting = open.filter(item => item.messages.at(-1)?.from === "customer" &&
    !isClosingMessage(item.messages.at(-1).text));
  const resolved = conversations.filter(item => item.resolved);
  const responseSeconds = [];

  conversations.forEach(conversation => {
    let lastCustomerAt = null;
    conversation.messages.forEach(message => {
      if (message.from === "customer") lastCustomerAt = message.createdAt;
      if (message.from === "agent" && lastCustomerAt) {
        responseSeconds.push(Math.max(0, (message.createdAt - lastCustomerAt) / 1000));
        lastCustomerAt = null;
      }
    });
  });

  const average = responseSeconds.length
    ? responseSeconds.reduce((total, seconds) => total + seconds, 0) / responseSeconds.length
    : null;
  const responseText = average === null ? "—"
    : average < 60 ? `${Math.round(average)} sec`
      : average < 3600 ? `${Math.round(average / 60)} min`
        : `${(average / 3600).toFixed(1)} hr`;

  setText("openTicketsMetric", open.length);
  setText("waitingMetric", waiting.length);
  setText("resolvedMetric", resolved.length);
  setText("responseMetric", responseText);
}

function renderIssueChart() {
  const counts = new Map();
  Object.values(state.conversations).forEach(conversation => {
    const category = conversation.category || "Unclassified";
    counts.set(category, (counts.get(category) || 0) + 1);
  });

  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map(([, count]) => count));
  $("issueChart").classList.remove("skeleton-chart");
  $("issueChart").innerHTML = entries.length
    ? entries.map(([label, count]) => `
      <div class="chart-row">
        <span class="chart-label">${escapeHtml(label)}</span>
        <div class="chart-track"><div class="chart-bar" style="width:${count / max * 100}%"></div></div>
        <span class="chart-value">${count}</span>
      </div>`).join("")
    : '<p class="memory-empty">Conversation categories will appear here.</p>';
}

function renderDashboard() {
  renderMetrics();
  renderIssueChart();
  const conversations = Object.values(state.conversations);
  setText("activityTotal", conversations.length);
  setText("activityOpen", conversations.filter(item => !item.resolved).length);
  setText("activityResolved", conversations.filter(item => item.resolved).length);
}

function isClosingMessage(text) {
  const value = String(text || "");
  if (value.includes("?") || /\b(?:please|check|confirm|send|update|help|issue|problem|error)\b/i.test(value)) {
    return false;
  }
  return /\b(?:thank you|thanks|i appreciate it|cheers|all good|that's all)\b/i.test(value);
}

function mapMessage(message) {
  const createdAt = new Date(message.created_at).getTime() || Date.now();
  return {
    id: message.id,
    from: message.sender === "agent" ? "agent" : "customer",
    text: String(message.content || ""),
    createdAt,
    time: formatTime(createdAt)
  };
}

async function loadFromSupabase() {
  const [customersResult, conversationsResult, messagesResult, notesResult] = await Promise.all([
    supabase.from("customers").select("*"),
    supabase.from("conversations").select("*"),
    supabase.from("messages").select("*").order("created_at", { ascending: true }),
    supabase.from("notes").select("*").order("created_at", { ascending: true })
  ]);
  for (const result of [customersResult, conversationsResult, messagesResult, notesResult]) {
    if (result.error) throw result.error;
  }

  const customerById = new Map((customersResult.data || []).map(customer => [customer.id, customer]));
  const messagesByConversation = new Map();
  (messagesResult.data || []).forEach(message => {
    const messages = messagesByConversation.get(message.conversation_id) || [];
    messages.push(mapMessage(message));
    messagesByConversation.set(message.conversation_id, messages);
  });
  const notesByConversation = new Map();
  (notesResult.data || []).forEach(note => notesByConversation.set(note.conversation_id, note));

  const loaded = {};
  (conversationsResult.data || []).forEach(dbConversation => {
    const customer = customerById.get(dbConversation.customer_id);
    if (!customer) return;
    const messages = messagesByConversation.get(dbConversation.id) || [];
    const note = notesByConversation.get(dbConversation.id);
    const id = String(dbConversation.id);
    const updatedAt = new Date(dbConversation.updated_at || dbConversation.created_at || 0).getTime();
    loaded[id] = {
      id,
      dbCustomerId: customer.id,
      conversationId: dbConversation.id,
      name: customer.name || "Customer",
      initials: initials(customer.name),
      email: customer.email || "",
      ticket: dbConversation.subject || `Conversation ${id.slice(0, 8)}`,
      customerSince: customer.created_at ? new Date(customer.created_at).toLocaleDateString() : "—",
      priority: dbConversation.priority || "Normal",
      resolved: dbConversation.status === "resolved",
      category: dbConversation.category || null,
      sentiment: dbConversation.sentiment || null,
      urgency: dbConversation.urgency || null,
      unread: Boolean(state.unread[id]),
      messages,
      lastTime: messages.at(-1)?.time || "",
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
      note: note?.content || "",
      noteId: note?.id || null
    };
  });
  state.conversations = loaded;

  if (!state.conversations[activeId]) activeId = Object.keys(loaded)[0] || null;
}

async function refreshConversationMessages(conversationId) {
  const conversation = state.conversations[String(conversationId)];
  if (!conversation) return;
  const { data, error } = await supabase
    .from("messages")
    .select("*")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true });
  if (error) throw error;

  conversation.messages = (data || []).map(mapMessage);
  conversation.lastTime = conversation.messages.at(-1)?.time || "";
  conversation.updatedAt = conversation.messages.at(-1)?.createdAt || Date.now();
  if (activeId !== conversation.id) conversation.unread = true;
  renderList();
  if (activeId === conversation.id) renderConversation();
  renderDashboard();
}

function subscribeToMessages() {
  realtimeChannel = supabase
    .channel("orbitdesk-live-messages")
    .on("postgres_changes", {
      event: "INSERT",
      schema: "public",
      table: "messages"
    }, payload => {
      refreshConversationMessages(payload.new.conversation_id).catch(error => {
        toast(`Live messages could not refresh: ${error.message}`);
      });
    })
    .subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        toast("Live updates are unavailable. Refresh the inbox to see new messages.");
      }
    });
}

async function updateSuggestion({ regenerate = false } = {}) {
  const conversation = current();
  if (suggestionController) suggestionController.abort();
  const version = ++suggestionVersion;
  const latest = latestCustomerMessage(conversation);
  const tone = $("toneSelect").value;
  const element = $("suggestionText");
  const useButton = $("useSuggestion");

  $("memoryList").innerHTML = '<p class="memory-empty">Loading relevant support history…</p>';
  setText("memoryUsed", "");

  if (!conversation || !latest) {
    element.classList.remove("skeleton-line");
    element.removeAttribute("aria-busy");
    element.textContent = conversation
      ? "No customer message yet. Wait for a customer message to draft a reply."
      : "Select a conversation to generate a reply.";
    useButton.disabled = true;
    $("regenerateSuggestion").disabled = true;
    $("memoryList").innerHTML = '<p class="memory-empty">No customer history available.</p>';
    return;
  }
  if (conversation.resolved) {
    element.classList.remove("skeleton-line");
    element.removeAttribute("aria-busy");
    element.textContent = "This ticket is resolved. Reopen it to generate a reply.";
    useButton.disabled = true;
    $("regenerateSuggestion").disabled = true;
    $("memoryList").innerHTML = '<p class="memory-empty">Memory is not retrieved for resolved conversations.</p>';
    return;
  }

  const cacheKey = `${conversation.id}:${latest.id}:${tone}`;
  if (!regenerate && suggestionCache.has(cacheKey)) {
    const cached = suggestionCache.get(cacheKey);
    element.textContent = cached.reply;
    renderMemories(cached.memories);
    useButton.disabled = false;
    $("regenerateSuggestion").disabled = false;
    return;
  }

  suggestionController = new AbortController();
  element.textContent = "";
  element.classList.add("skeleton-line");
  element.setAttribute("aria-busy", "true");
  useButton.disabled = true;
  $("regenerateSuggestion").disabled = true;

  try {
    const result = await suggestReply(
      supabase,
      conversation.conversationId,
      tone,
      {
        signal: suggestionController.signal,
        onMeta: metadata => {
          if (version !== suggestionVersion || current()?.id !== conversation.id) return;
          conversation.category = metadata.category || conversation.category;
          conversation.sentiment = metadata.sentiment || conversation.sentiment;
          conversation.urgency = metadata.urgency || conversation.urgency;
          renderCustomerFlags(conversation);
          renderMemories(metadata.memories);
        },
        onChunk: text => {
          if (version !== suggestionVersion || current()?.id !== conversation.id) return;
          element.classList.remove("skeleton-line");
          element.removeAttribute("aria-busy");
          element.textContent += text;
        }
      }
    );
    if (version !== suggestionVersion || current()?.id !== conversation.id) return;
    if (typeof result.reply !== "string" || !result.reply.trim()) {
      throw new Error("The AI service returned an empty suggestion.");
    }

    conversation.category = result.category || conversation.category;
    conversation.sentiment = result.sentiment || conversation.sentiment;
    conversation.urgency = result.urgency || conversation.urgency;
    renderCustomerFlags(conversation);
    suggestionCache.set(cacheKey, {
      reply: result.reply.trim(),
      memories: Array.isArray(result.memories) ? result.memories : []
    });
    element.textContent = result.reply.trim();
    renderMemories(result.memories);
    useButton.disabled = false;
    $("regenerateSuggestion").disabled = false;
    renderList();
    renderDashboard();
  } catch (error) {
    if (error.name === "AbortError" || version !== suggestionVersion) return;
    element.textContent = "Could not generate a suggestion. Check the service and retry.";
    $("memoryList").innerHTML = '<p class="memory-empty">Memory could not be retrieved.</p>';
    $("regenerateSuggestion").disabled = false;
    toast(error.message);
  } finally {
    element.classList.remove("skeleton-line");
    element.removeAttribute("aria-busy");
  }
}

function renderMemories(memories) {
  const entries = Array.isArray(memories) ? memories.filter(item => typeof item === "string" && item.trim()) : [];
  $("memoryList").innerHTML = entries.length
    ? entries.map(memory => `<p class="memory-item">${escapeHtml(memory)}</p>`).join("")
    : '<p class="memory-empty">No relevant customer memories were found.</p>';
  setText("memoryUsed", entries.length
    ? `${entries.length} relevant ${entries.length === 1 ? "memory" : "memories"} used`
    : "No customer memories used");
}

async function saveMessage(conversation, sender, content) {
  const { data, error } = await supabase
    .from("messages")
    .insert({
      conversation_id: conversation.conversationId,
      sender,
      content
    })
    .select()
    .single();
  if (error) throw error;
  const message = mapMessage(data);
  conversation.messages.push(message);
  conversation.lastTime = message.time;
  conversation.updatedAt = message.createdAt;
  return message;
}

async function sendMessage(rawText) {
  const conversation = current();
  const content = String(rawText || "").trim();
  if (!conversation || !content || conversation.resolved || sendingMessage) return;

  sendingMessage = true;
  setDisabled("messageForm", true);
  const customerMessage = latestCustomerMessage(conversation);
  try {
    const sentMessage = await saveMessage(conversation, "agent", content);
    $("messageInput").value = "";
    renderConversation();
    renderList();
    renderDashboard();

    if (customerMessage && sentMessage.id !== undefined && sentMessage.id !== null) {
      try {
        await rememberInteraction(supabase, conversation.conversationId, sentMessage.id, content);
        toast("Reply sent and saved to customer memory.", "success");
      } catch (error) {
        toast(`Reply was sent, but customer memory could not be updated: ${error.message}`);
      }
    } else {
      toast("Reply sent. There was no customer message to add to memory.", "success");
    }
  } catch (error) {
    toast(`Message could not be saved: ${error.message}`);
  } finally {
    sendingMessage = false;
    setDisabled("messageForm", false);
    $("messageInput").disabled = Boolean(current()?.resolved);
  }
}

async function changePriority(priority) {
  const conversation = current();
  if (!conversation) return;
  const previous = conversation.priority;
  conversation.priority = priority;
  try {
    const { error } = await supabase
      .from("conversations")
      .update({ priority })
      .eq("id", conversation.conversationId);
    if (error) throw error;
    renderList();
  } catch (error) {
    conversation.priority = previous;
    $("prioritySelect").value = previous;
    toast(`Priority could not be updated: ${error.message}`);
  }
}

async function toggleResolution() {
  const conversation = current();
  if (!conversation) return;
  const previous = conversation.resolved;
  conversation.resolved = !previous;
  const status = conversation.resolved ? "resolved" : "open";
  try {
    const { error } = await supabase
      .from("conversations")
      .update({ status })
      .eq("id", conversation.conversationId);
    if (error) throw error;
    renderList();
    renderConversation();
    renderDashboard();
  } catch (error) {
    conversation.resolved = previous;
    renderConversation();
    toast(`Ticket status could not be updated: ${error.message}`);
  }
}

async function saveNote() {
  const conversation = current();
  if (!conversation) return;
  const content = $("internalNote").value.trim();
  setText("noteFeedback", "Saving…");

  try {
    if (conversation.noteId) {
      const { error } = await supabase
        .from("notes")
        .update({ content })
        .eq("id", conversation.noteId);
      if (error) throw error;
    } else if (content) {
      const { data, error } = await supabase
        .from("notes")
        .insert({ conversation_id: conversation.conversationId, content })
        .select("id")
        .single();
      if (error) throw error;
      conversation.noteId = data.id;
    }

    conversation.note = content;
    noteDrafts.delete(conversation.id);
    setText("noteFeedback", "Saved");
  } catch (error) {
    setText("noteFeedback", "Could not save");
    toast(`Internal note could not be saved: ${error.message}`);
  }
}

async function createConversation(event) {
  event.preventDefault();
  const button = $("createConversationBtn");
  const errorElement = $("newConversationError");
  errorElement.textContent = "";
  button.disabled = true;
  const name = $("newCustomerName").value.trim();
  const email = $("newCustomerEmail").value.trim();
  const subject = $("newConversationSubject").value.trim();

  try {
    let customer;
    const { data: existing, error: lookupError } = await supabase
      .from("customers")
      .select("id,name,email,created_at")
      .ilike("email", email)
      .limit(1);
    if (lookupError) throw lookupError;
    customer = existing?.[0];
    if (!customer) {
      const { data, error } = await supabase
        .from("customers")
        .insert({ name, email })
        .select("id,name,email,created_at")
        .single();
      if (error) throw error;
      customer = data;
    }

    const { data: dbConversation, error: conversationError } = await supabase
      .from("conversations")
      .insert({
        customer_id: customer.id,
        subject,
        status: "open",
        priority: "Normal"
      })
      .select()
      .single();
    if (conversationError) throw conversationError;

    const conversation = {
      id: String(dbConversation.id),
      dbCustomerId: customer.id,
      conversationId: dbConversation.id,
      name: customer.name || name,
      initials: initials(customer.name || name),
      email: customer.email || email,
      ticket: dbConversation.subject || subject,
      customerSince: customer.created_at ? new Date(customer.created_at).toLocaleDateString() : "Today",
      priority: dbConversation.priority || "Normal",
      resolved: false,
      category: null,
      sentiment: null,
      urgency: null,
      unread: false,
      messages: [],
      lastTime: "",
      updatedAt: Date.now(),
      note: "",
      noteId: null
    };
    state.conversations[conversation.id] = conversation;
    $("newConversationDialog").close();
    $("newConversationForm").reset();
    selectConversation(conversation.id);
    renderList();
    renderDashboard();
    toast("Conversation created.", "success");
  } catch (error) {
    errorElement.textContent = error.message || "Conversation could not be created.";
  } finally {
    button.disabled = false;
  }
}

function exportConversations() {
  const rows = [
    ["Conversation", "Customer", "Email", "Status", "Priority", "Category", "Latest message"],
    ...Object.values(state.conversations).map(item => [
      item.ticket,
      item.name,
      item.email,
      item.resolved ? "Resolved" : "Open",
      item.priority,
      item.category || "Unclassified",
      lastMessage(item)
    ])
  ];
  const csv = rows.map(row => row.map(value => {
    const text = String(value ?? "");
    const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
    return `"${safeText.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `orbitdesk-conversations-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function showPage(page) {
  const inbox = page === "inbox";
  $("inboxNav").classList.toggle("active", inbox);
  $("activityNav").classList.toggle("active", !inbox);
  $("inboxPage").hidden = !inbox;
  $("activityPage").hidden = inbox;
  setText("pageTitle", inbox ? "Inbox" : "Activity");
  $("searchBox").style.display = inbox ? "flex" : "none";
  if (!inbox) renderDashboard();
}

function openDetailsDrawer() {
  $("detailsPanel").classList.add("open");
  $("drawerBackdrop").hidden = false;
  $("detailsToggle").setAttribute("aria-expanded", "true");
}

function closeDetailsDrawer() {
  $("detailsPanel").classList.remove("open");
  $("drawerBackdrop").hidden = true;
  $("detailsToggle").setAttribute("aria-expanded", "false");
}

function showLoadingSkeleton() {
  $("conversationList").setAttribute("aria-busy", "true");
  $("conversationList").innerHTML = Array.from({ length: 5 }, () => `
    <div class="skeleton-row" aria-hidden="true">
      <span class="skeleton-line" style="width:55%"></span>
      <span class="skeleton-line"></span>
    </div>`).join("");
  $("issueChart").innerHTML = Array.from({ length: 4 }, () =>
    '<div class="skeleton-line"></div>').join("");
  $("issueChart").classList.add("skeleton-chart");
}

async function loadWorkspace(user) {
  showWorkspace(user);
  showLoadingSkeleton();
  try {
    await loadFromSupabase();
    renderList();
    $("conversationList").removeAttribute("aria-busy");
    renderConversation();
    renderDashboard();
    subscribeToMessages();
  } catch (error) {
    $("conversationList").removeAttribute("aria-busy");
    $("conversationList").innerHTML = `
      <div class="empty-list">
        Inbox could not load. Check Supabase connectivity and your support-agent RLS policies.
      </div>`;
    toast(`Inbox could not load: ${error.message}`);
  }
}

async function checkApiHealth() {
  try {
    await fetchHealth();
    setText("aiStatusSmall", "API online");
    $("aiStatusDot").classList.remove("offline");
  } catch {
    setText("aiStatusSmall", "API unavailable");
    $("aiStatusDot").classList.add("offline");
  }
}

function wireEvents() {
  $("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    setDisabled("loginSubmit", true);
    setText("loginError", "");
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: $("loginEmail").value.trim(),
        password: $("loginPassword").value
      });
      if (error) throw error;
      if (!isSupportAgent(data.user)) {
        await supabase.auth.signOut();
        throw new Error("This account does not have the support-agent role.");
      }
      await loadWorkspace(data.user);
    } catch (error) {
      setText("loginError", error.message || "Sign in failed.");
    } finally {
      setDisabled("loginSubmit", false);
    }
  });

  $("signOutBtn").addEventListener("click", async () => {
    try {
      if (realtimeChannel) await supabase.removeChannel(realtimeChannel);
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      state.conversations = {};
      showLogin();
    } catch (error) {
      toast(`Could not sign out: ${error.message}`);
    }
  });
  $("messageForm").addEventListener("submit", event => {
    event.preventDefault();
    sendMessage($("messageInput").value);
  });
  $("messageInput").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("messageForm").requestSubmit();
    }
  });
  $("useSuggestion").addEventListener("click", () => {
    const conversation = current();
    const suggestion = $("suggestionText").textContent.trim();
    if (!conversation || conversation.resolved || $("useSuggestion").disabled || !suggestion) return;
    $("messageInput").value = suggestion;
    $("messageInput").focus();
  });
  $("regenerateSuggestion").addEventListener("click", () => updateSuggestion({ regenerate: true }));
  $("toneSelect").value = localStorage.getItem(TONE_KEY) || "friendly";
  $("toneSelect").addEventListener("change", () => {
    localStorage.setItem(TONE_KEY, $("toneSelect").value);
    updateSuggestion();
  });
  $("prioritySelect").addEventListener("change", event => changePriority(event.target.value));
  $("resolveBtn").addEventListener("click", toggleResolution);
  $("saveNote").addEventListener("click", saveNote);
  $("internalNote").addEventListener("input", event => {
    if (activeId) noteDrafts.set(activeId, event.target.value);
  });
  $("searchInput").addEventListener("input", renderList);
  $("inboxNav").addEventListener("click", () => showPage("inbox"));
  $("activityNav").addEventListener("click", () => showPage("activity"));
  document.querySelectorAll(".filter-tab").forEach(button => {
    button.addEventListener("click", () => {
      activeFilter = button.dataset.filter;
      localStorage.setItem(CONVERSATION_FILTER_KEY, activeFilter);
      document.querySelectorAll(".filter-tab").forEach(tab => {
        const selected = tab === button;
        tab.classList.toggle("active", selected);
        tab.setAttribute("aria-pressed", String(selected));
      });
      renderList();
    });
  });
  $("newConversationBtn").addEventListener("click", () => $("newConversationDialog").showModal());
  $("newConversationForm").addEventListener("submit", createConversation);
  $("cancelNewConversation").addEventListener("click", () => $("newConversationDialog").close());
  $("closeNewConversation").addEventListener("click", () => $("newConversationDialog").close());
  $("exportCsv").addEventListener("click", exportConversations);
  $("detailsToggle").addEventListener("click", openDetailsDrawer);
  $("drawerBackdrop").addEventListener("click", closeDetailsDrawer);
  document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      $("searchInput").focus();
    }
    if (event.key === "Escape") closeDetailsDrawer();
  });
}

async function initialize() {
  wireEvents();
  try {
    supabase = getSupabaseClient();
    setDisabled("loginSubmit", true);
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    const user = data.session?.user;
    if (!user) {
      showLogin();
    } else if (!isSupportAgent(user)) {
      await supabase.auth.signOut();
      showLogin("This account does not have the support-agent role.");
    } else {
      await loadWorkspace(user);
    }

    supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        state.conversations = {};
        showLogin();
      }
    });
  } catch (error) {
    showLogin(`Supabase could not initialize: ${error.message}`);
  } finally {
    setDisabled("loginSubmit", false);
  }

  await checkApiHealth();
  const isMac = navigator.platform.toLowerCase().includes("mac");
  setText("shortcutHint", isMac ? "⌘ K" : "Ctrl K");
  document.querySelectorAll(".filter-tab").forEach(tab => {
    const selected = tab.dataset.filter === activeFilter;
    tab.classList.toggle("active", selected);
    tab.setAttribute("aria-pressed", String(selected));
  });
}

initialize();
