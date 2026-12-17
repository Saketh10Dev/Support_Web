/* ==========================================
   ORBITDESK - AI CUSTOMER SUPPORT DASHBOARD
   Supabase + Groq + Hindsight demo application

   Frontend expects:
   POST http://localhost:3000/api/suggest
   Body: { customerId, message, customerName, conversationId, orderNumber, orderStatus, product, deliveryNote }
   Response: { reply: string, memories?: string }

   IMPORTANT:
   - AI suggestions are drafts; they are never sent automatically.
   - This file does not write unapproved drafts into Hindsight.
   - Customer memory isolation must also be enforced by the backend.
========================================== */

// ==========================================
// CONFIGURATION
// ==========================================

const SUPABASE_URL = "https://mgezgvjanpkofxyyenix.supabase.co";
const SUPABASE_KEY = "sb_publishable_ihKwcFREkNsMshEvJRawQQ_VpvT9aU4";
const API_BASE_URL = "http://localhost:3000";

const STORAGE_KEY = "orbitdesk-support-v4";
const normalizedSupabaseUrl = SUPABASE_URL.replace(/\/+$/, "");

const hasSupabaseConfig =
  /^https:\/\/[^/]+$/i.test(normalizedSupabaseUrl) &&
  !SUPABASE_URL.includes("YOUR_") &&
  Boolean(SUPABASE_KEY) &&
  !SUPABASE_KEY.includes("YOUR_");

let supabaseClient = null;
let supabaseInitializationError = null;

if (hasSupabaseConfig) {
  try {
    if (!window.supabase) {
      throw new Error("The Supabase JavaScript client did not load.");
    }

    supabaseClient = window.supabase.createClient(
      normalizedSupabaseUrl,
      SUPABASE_KEY
    );
  } catch (error) {
    supabaseInitializationError = error;
    console.error("Supabase initialization failed:", error);
  }
}

// ==========================================
// INITIAL DEMO DATA
// ==========================================

const seedCustomers = {
  alex: {
    id: "alex",
    name: "Alex Morgan",
    initials: "AM",
    email: "alex.morgan@email.com",
    kind: "New customer",
    tag: "NEW CUSTOMER",
    since: "First contact",
    orders: "0",
    value: "$0.00",
    ticket: "#ORB-2048",
    order: "No order yet",
    status: "—",
    product: "No recent purchases",
    description: "Order details unavailable",
    price: "—",
    progress: 0,
    priority: "Normal",
    resolved: false,
    resolvedAt: null,
    unread: false,
    note: "Verify the email and order number before promising a delivery date.",
    messages: [
      {
        from: "customer",
        text: "Hi! I placed an order a few days ago, but I haven't received any shipping updates yet. Could you help me check what's happening?",
        time: "10:24 AM"
      },
      {
        from: "agent",
        text: "Hey Alex! Thanks for reaching out. I'd be happy to look into that for you.",
        time: "10:25 AM"
      },
      {
        from: "customer",
        text: "Could you tell me where the order is or when it should arrive?",
        time: "10:26 AM"
      }
    ],
    activity: [
      ["✉", "Conversation started", "Today · Email"],
      ["♙", "New customer profile", "First interaction"]
    ]
  },

  taylor: {
    id: "taylor",
    name: "Taylor Reed",
    initials: "TR",
    email: "taylor.reed@email.com",
    kind: "Returning customer",
    tag: "RETURNING CUSTOMER",
    since: "May 14, 2024",
    orders: "6",
    value: "$684.50",
    ticket: "#ORB-1932",
    order: "#ORD-78241",
    status: "In transit",
    product: "Wireless Headphones Pro",
    description: "Midnight black · Qty 1",
    price: "$149.00",
    progress: 68,
    priority: "High",
    resolved: false,
    resolvedAt: null,
    unread: true,
    note: "Returning customer. Prefers email updates. Check carrier scan before sharing an ETA.",
    messages: [
      {
        from: "customer",
        text: "Hey again! I'm checking on my latest order. The tracking page hasn't changed since yesterday. Is everything okay?",
        time: "9:42 AM"
      },
      {
        from: "agent",
        text: "Hi Taylor, welcome back! I'll check the latest carrier update for order #ORD-78241.",
        time: "9:44 AM"
      },
      {
        from: "customer",
        text: "Could you check whether it is held up and send me an update if you find one?",
        time: "9:45 AM"
      }
    ],
    activity: [
      ["▣", "Order #ORD-78241 updated", "Yesterday · In transit"],
      ["✓", "Previous ticket resolved", "Nov 28 · Refund query"],
      ["✉", "Customer contacted support", "Today · Email"]
    ]
  }
};

// ==========================================
// APPLICATION STATE
// ==========================================

const state = {
  customers: {},
  responseTimes: [],
  unread: {}
};

let activeId = "alex";
let activeFilter = "all";
let suggestionRequestVersion = 0;
const suggestionCache = new Map();
const suggestionRequests = new Map();
let sendingMessage = false;
let priorityRequestVersion = 0;
let resolutionRequestVersion = 0;

const noteDrafts = {};
const replyTimers = {};
const typingTimers = {};

const $ = id => document.getElementById(id);

// ==========================================
// GENERAL HELPERS
// ==========================================

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[character]));
}

function current() {
  return state.customers[activeId] || null;
}

function timeNow() {
  return new Date().toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit"
  });
}

function todayKey() {
  const date = new Date();

  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";

  return date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit"
  });
}

function lastMessage(customer) {
  const messages = customer?.messages || [];
  return messages.length ? messages[messages.length - 1].text : "No messages yet";
}

function lastMessageTime(customer) {
  const messages = customer?.messages || [];
  return messages.length ? messages[messages.length - 1].time : "";
}

function latestCustomerMessage(customer) {
  const messages = customer?.messages || [];

  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].from === "customer") return messages[index];
  }

  return null;
}

function getCustomerDeliveryNote(customer) {
  return customer.id === "alex"
    ? "No order is currently associated with this customer profile."
    : "Carrier has your package. Latest scan: Regional sorting facility.";
}

function isClosingMessage(text) {
  const value = String(text || "");

  const asksForHelp =
    value.includes("?") ||
    /\b(?:can|could|would) you\b|\bplease\b|\b(?:tell|send|check|confirm|update) me\b|\blet me know\b|\bneed (?:help|you|a|an|the|to)\b|\b(?:still|can't|cannot|won't|doesn't|isn't|not working|problem|issue|error|haven't|hasn't)\b/i.test(value);

  if (asksForHelp) return false;

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return /\b(?:thank you|thanks|i appreciate (?:it|your help)|cheers|all good|that's all)\b/.test(normalized);
}

function cloneData(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value));
}

function ensureCustomerShape(customer) {
  customer.messages = Array.isArray(customer.messages) ? customer.messages : [];
  customer.activity = Array.isArray(customer.activity) ? customer.activity : [];
  customer.priority = customer.priority || "Normal";
  customer.resolved = Boolean(customer.resolved);
  customer.unread = Boolean(customer.unread);

  const now = Date.now();

  customer.messages.forEach((message, index) => {
    message.from = message.from === "agent" ? "agent" : "customer";
    message.text = String(message.text ?? "");
    message.createdAt = Number(message.createdAt) ||
      now - ((customer.messages.length - index) * 60000);
    message.time = message.time || formatTime(message.createdAt);
  });

  return customer;
}

function setText(id, value) {
  const element = $(id);
  if (element) element.textContent = value ?? "";
}

function setDisabled(id, disabled) {
  const element = $(id);
  if (element) element.disabled = Boolean(disabled);
}

// ==========================================
// LOCAL STORAGE
// ==========================================

function loadLocalData() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;

    const saved = JSON.parse(raw);

    state.responseTimes = Array.isArray(saved.responseTimes)
      ? saved.responseTimes
      : [];

    state.unread = saved.unread && typeof saved.unread === "object"
      ? saved.unread
      : {};

    if (!supabaseClient && saved.customers && typeof saved.customers === "object") {
      state.customers = saved.customers;
    }
  } catch (error) {
    console.warn("Local data could not be loaded:", error);
  }
}

function saveState() {
  try {
    const unread = {};

    Object.values(state.customers).forEach(customer => {
      unread[customer.id] = Boolean(customer.unread);
    });

    state.unread = unread;

    const payload = {
      responseTimes: state.responseTimes,
      unread,
      customers: supabaseClient ? undefined : state.customers
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (error) {
    console.warn("Local data could not be saved:", error);
  }
}

// ==========================================
// SUPABASE: SEED DEMO RECORDS
// ==========================================

async function seedSupabase() {
  if (!supabaseClient) return;

  const { data: existingCustomers, error: customerFetchError } =
    await supabaseClient.from("customers").select("*");

  if (customerFetchError) throw customerFetchError;

  for (const template of Object.values(seedCustomers)) {
    let dbCustomer = existingCustomers.find(
      customer => customer.email?.toLowerCase() === template.email.toLowerCase()
    );

    if (!dbCustomer) {
      const { data, error } = await supabaseClient
        .from("customers")
        .insert({
          name: template.name,
          email: template.email
        })
        .select()
        .single();

      if (error) throw error;

      dbCustomer = data;
      existingCustomers.push(dbCustomer);
    }

    // Match the demo ticket subject rather than arbitrarily choosing the
    // first conversation belonging to this customer.
    const { data: existingConversations, error: conversationError } =
      await supabaseClient
        .from("conversations")
        .select("*")
        .eq("customer_id", dbCustomer.id)
        .eq("subject", template.ticket);

    if (conversationError) throw conversationError;

    let dbConversation = existingConversations[0];

    if (!dbConversation) {
      const { data, error } = await supabaseClient
        .from("conversations")
        .insert({
          customer_id: dbCustomer.id,
          subject: template.ticket,
          status: template.resolved ? "resolved" : "open",
          priority: template.priority
        })
        .select()
        .single();

      if (error) throw error;
      dbConversation = data;
    }

    const { data: existingMessages, error: messageError } =
      await supabaseClient
        .from("messages")
        .select("id")
        .eq("conversation_id", dbConversation.id)
        .limit(1);

    if (messageError) throw messageError;

    if (!existingMessages.length) {
      const messages = template.messages.map((message, index) => ({
        conversation_id: dbConversation.id,
        sender: message.from,
        content: message.text,
        created_at: new Date(
          Date.now() - (template.messages.length - index) * 60000
        ).toISOString()
      }));

      const { error } = await supabaseClient
        .from("messages")
        .insert(messages);

      if (error) throw error;
    }

    if (template.note) {
      const { data: existingNotes, error: noteError } =
        await supabaseClient
          .from("notes")
          .select("id")
          .eq("conversation_id", dbConversation.id)
          .limit(1);

      if (noteError) throw noteError;

      if (!existingNotes.length) {
        const { error } = await supabaseClient
          .from("notes")
          .insert({
            conversation_id: dbConversation.id,
            content: template.note
          });

        if (error) throw error;
      }
    }
  }
}

// ==========================================
// SUPABASE: LOAD APPLICATION DATA
// ==========================================

async function loadFromSupabase() {
  await seedSupabase();

  const [
    customersResult,
    conversationsResult,
    messagesResult,
    notesResult
  ] = await Promise.all([
    supabaseClient.from("customers").select("*"),
    supabaseClient.from("conversations").select("*"),
    supabaseClient
      .from("messages")
      .select("*")
      .order("created_at", { ascending: true }),
    supabaseClient
      .from("notes")
      .select("*")
      .order("created_at", { ascending: true })
  ]);

  for (const result of [
    customersResult,
    conversationsResult,
    messagesResult,
    notesResult
  ]) {
    if (result.error) throw result.error;
  }

  const dbCustomers = customersResult.data || [];
  const dbConversations = conversationsResult.data || [];
  const dbMessages = messagesResult.data || [];
  const dbNotes = notesResult.data || [];

  const loadedCustomers = {};

  dbCustomers.forEach(dbCustomer => {
    const template = Object.values(seedCustomers).find(
      customer => customer.email.toLowerCase() ===
        String(dbCustomer.email || "").toLowerCase()
    );

    const key = template ? template.id : dbCustomer.id;

    // Keep the demo ticket association deterministic.
    const conversation = template
      ? dbConversations.find(item =>
          item.customer_id === dbCustomer.id &&
          item.subject === template.ticket
        )
      : dbConversations.find(item => item.customer_id === dbCustomer.id);

    const customerMessages = conversation
      ? dbMessages.filter(message => message.conversation_id === conversation.id)
      : [];

    const customerNotes = conversation
      ? dbNotes.filter(note => note.conversation_id === conversation.id)
      : [];

    const customer = template
      ? cloneData(template)
      : {
          id: key,
          name: dbCustomer.name || "Customer",
          initials: String(dbCustomer.name || "C")
            .split(/\s+/)
            .map(part => part[0])
            .join("")
            .slice(0, 2)
            .toUpperCase(),
          email: dbCustomer.email || "",
          kind: "Customer",
          tag: "CUSTOMER",
          since: "Customer",
          orders: "—",
          value: "—",
          ticket: "Support ticket",
          order: "—",
          status: "—",
          product: "—",
          description: "—",
          price: "—",
          progress: 0,
          priority: "Normal",
          resolved: false,
          resolvedAt: null,
          unread: false,
          note: "",
          messages: [],
          activity: []
        };

    customer.id = key;
    customer.dbId = dbCustomer.id;
    customer.conversationId = conversation?.id || null;

    if (conversation) {
      customer.priority = conversation.priority || "Normal";
      customer.resolved = conversation.status === "resolved";
    }

    if (customerMessages.length) {
      customer.messages = customerMessages.map(message => {
        const createdAt = new Date(message.created_at).getTime();

        return {
          id: message.id,
          from: message.sender === "agent" ? "agent" : "customer",
          text: message.content,
          createdAt,
          time: formatTime(createdAt)
        };
      });
    }

    if (customerNotes.length) {
      customer.note = customerNotes[customerNotes.length - 1].content || "";
    }

    if (Object.prototype.hasOwnProperty.call(state.unread, key)) {
      customer.unread = Boolean(state.unread[key]);
    }

    loadedCustomers[key] = ensureCustomerShape(customer);
  });

  state.customers = loadedCustomers;

  if (!state.customers[activeId]) {
    activeId = Object.keys(state.customers)[0] || "alex";
  }
}

// ==========================================
// SUPABASE: WRITE HELPERS
// ==========================================

async function saveMessageToSupabase(customer, message) {
  if (!customer.conversationId) {
    throw new Error("This customer has no conversation in Supabase.");
  }

  const { data, error } = await supabaseClient
    .from("messages")
    .insert({
      conversation_id: customer.conversationId,
      sender: message.from,
      content: message.text
    })
    .select()
    .single();

  if (error) throw error;
  return data;
}

async function updateConversationInSupabase(customer) {
  if (!customer.conversationId) {
    throw new Error("Conversation not found.");
  }

  const { error } = await supabaseClient
    .from("conversations")
    .update({
      priority: customer.priority,
      status: customer.resolved ? "resolved" : "open"
    })
    .eq("id", customer.conversationId);

  if (error) throw error;
}

async function saveNoteToSupabase(customer, content) {
  if (!customer.conversationId) {
    throw new Error("Conversation not found.");
  }

  const { data: existingNotes, error: selectError } =
    await supabaseClient
      .from("notes")
      .select("id")
      .eq("conversation_id", customer.conversationId)
      .order("created_at", { ascending: false })
      .limit(1);

  if (selectError) throw selectError;

  if (existingNotes?.length) {
    const { error } = await supabaseClient
      .from("notes")
      .update({ content })
      .eq("id", existingNotes[0].id);

    if (error) throw error;
  } else {
    const { error } = await supabaseClient
      .from("notes")
      .insert({
        conversation_id: customer.conversationId,
        content
      });

    if (error) throw error;
  }
}

// ==========================================
// CONVERSATION LIST
// ==========================================

function renderList() {
  const list = $("conversationList");
  if (!list) return;

  const query = ($("searchInput")?.value || "").trim().toLowerCase();
  const customers = Object.values(state.customers);

  const entries = customers.filter(customer => {
    const matchesFilter =
      activeFilter === "all" ||
      (activeFilter === "open" && !customer.resolved) ||
      (activeFilter === "resolved" && customer.resolved);

    const searchableText = [
      customer.name,
      customer.email,
      customer.ticket,
      lastMessage(customer)
    ].join(" ").toLowerCase();

    return matchesFilter && (!query || searchableText.includes(query));
  });

  if (!entries.length) {
    list.innerHTML = '<div class="empty-list">No conversations match this view.</div>';
  } else {
    list.innerHTML = entries.map(customer => `
      <button
        class="conversation-item ${customer.id === activeId ? "active" : ""}"
        data-id="${escapeHtml(customer.id)}"
        type="button"
      >
        <span class="conversation-top">
          <span class="mini-avatar ${customer.id === "taylor" ? "taylor" : ""}">
            ${escapeHtml(customer.initials)}
          </span>
          <span class="conversation-name">${escapeHtml(customer.name)}</span>
          <span class="conversation-time">${escapeHtml(lastMessageTime(customer))}</span>
          ${customer.unread ? '<i class="unread-dot" aria-label="Unread"></i>' : ""}
        </span>
        <span class="conversation-preview">${escapeHtml(lastMessage(customer))}</span>
        <span class="conversation-meta">
          <span class="conversation-kind">${escapeHtml(customer.kind)}</span>
          <span class="list-status ${customer.resolved ? "resolved" : ""}">
            ${customer.resolved ? "Resolved" : escapeHtml(customer.priority)}
          </span>
        </span>
      </button>
    `).join("");
  }

  list.querySelectorAll("[data-id]").forEach(button => {
    button.addEventListener("click", () => {
      selectConversation(button.dataset.id);
    });
  });

  const unreadCount = customers.filter(customer => customer.unread).length;

  setText("inboxCount", unreadCount);
  setText("totalConversations", customers.length);
  setText("conversationSummary", `${customers.length} conversations · ${unreadCount} unread`);
}

// ==========================================
// SWITCH CONVERSATION
// ==========================================

function selectConversation(id) {
  if (!state.customers[id] || id === activeId) return;

  if ($("internalNote")) {
    noteDrafts[activeId] = $("internalNote").value;
  }

  activeId = id;
  const customer = current();

  customer.unread = false;
  suggestionRequestVersion++;

  if ($("messageInput")) $("messageInput").value = "";
  if ($("typingIndicator")) $("typingIndicator").hidden = true;

  saveState();
  renderList();
  renderConversation();
  renderDashboard();
}

// ==========================================
// RENDER CHAT AND CUSTOMER DETAILS
// ==========================================

function renderConversation() {
  const customer = current();
  if (!customer) return;

  setText("headerAvatar", customer.initials);
  setText("profileAvatar", customer.initials);
  setText("headerName", customer.name);
  setText("headerSub", `${customer.email} · ${customer.kind}`);

  setText("profileName", customer.name);
  setText("profileEmail", customer.email);
  setText("customerTag", customer.tag);
  setText("customerSince", customer.since);
  setText("totalOrders", customer.orders);
  setText("lifetimeValue", customer.value);

  setText("ticketId", customer.ticket);
  setText("orderNumber", customer.order);
  setText("orderStatus", customer.status);
  setText("productName", customer.product);
  setText("productDescription", customer.description);
  setText("productPrice", customer.price);

  if ($("trackingFill")) {
    $("trackingFill").style.width = `${Math.max(0, Math.min(100, Number(customer.progress) || 0))}%`;
  }

  setText(
    "deliveryNote",
    getCustomerDeliveryNote(customer)
  );

  if ($("prioritySelect")) $("prioritySelect").value = customer.priority;

  setText("resolveBtn", customer.resolved ? "Reopen ticket" : "Resolve ticket");
  $("resolveBtn")?.classList.toggle("reopen", customer.resolved);

  setText("ticketStatus", customer.resolved ? "● Resolved" : "● Open");
  $("ticketStatus")?.classList.toggle("resolved", customer.resolved);

  if ($("messageInput")) {
    $("messageInput").disabled = customer.resolved;
    $("messageInput").placeholder = customer.resolved
      ? "Reopen this ticket to reply..."
      : "Write a reply...";
  }

  const messagesHTML = customer.messages.map(message => {
    const incoming = message.from === "customer";

    return `
      <div class="message-row ${incoming ? "incoming" : "outgoing"}">
        ${incoming
          ? `<div class="avatar message-avatar">${escapeHtml(customer.initials)}</div>`
          : ""}
        <div class="message-content">
          <div class="message-meta ${incoming ? "" : "right"}">
            <strong>${incoming ? escapeHtml(customer.name) : "You"}</strong>
            <span>${escapeHtml(message.time)}</span>
          </div>
          <div class="bubble ${incoming ? "" : "agent-bubble"}">${escapeHtml(message.text)}</div>
        </div>
        ${incoming ? "" : '<div class="agent-avatar message-avatar agent">JD</div>'}
      </div>
    `;
  }).join("");

  $("messages").innerHTML = `
    <div class="date-divider"><span>Conversation history</span></div>
    ${messagesHTML}
  `;

  $("activityList").innerHTML = customer.activity
    .slice(-4)
    .reverse()
    .map(activity => `
      <div class="activity-item">
        <span class="activity-icon">${escapeHtml(activity[0])}</span>
        <div>
          <strong>${escapeHtml(activity[1])}</strong>
          <small>${escapeHtml(activity[2])}</small>
        </div>
      </div>
    `).join("");

  $("internalNote").value =
    Object.prototype.hasOwnProperty.call(noteDrafts, customer.id)
      ? noteDrafts[customer.id]
      : customer.note || "";

  setText("noteFeedback", "");

  updateSuggestion();

  $("messages").scrollTop = $("messages").scrollHeight;
}

// ==========================================
// AI SUGGESTIONS: HINDSIGHT RECALL + GROQ
// ==========================================

async function updateSuggestion() {
  const customer = current();
  if (!customer) return;

  const requestVersion = ++suggestionRequestVersion;
  const latest = latestCustomerMessage(customer);
  const suggestionElement = $("suggestionText");
  const useButton = $("useSuggestion");

  if (!latest) {
    suggestionElement.textContent = "No customer message yet. Ask the customer how you can help.";
    useButton.disabled = true;
    return;
  }

  if (customer.resolved) {
    suggestionElement.textContent = "This ticket is resolved. Reopen it to generate a reply.";
    useButton.disabled = true;
    return;
  }

  suggestionElement.textContent = "✦ Recalling customer context and generating a reply...";
  useButton.disabled = true;

  const customerMemoryId = customer.dbId || customer.id;
  const orderContext = {
    orderNumber: customer.order,
    orderStatus: customer.status,
    product: customer.product,
    deliveryNote: getCustomerDeliveryNote(customer)
  };
  const cacheKey = JSON.stringify([
    customerMemoryId,
    latest.text,
    orderContext.orderStatus
  ]);

  const showSuggestion = reply => {
    const activeCustomer = current();
    const activeLatest = latestCustomerMessage(activeCustomer);
    const activeMemoryId =
      activeCustomer && (activeCustomer.dbId || activeCustomer.id);
    const activeKey = activeLatest
      ? JSON.stringify([
          activeMemoryId,
          activeLatest.text,
          activeCustomer.status
        ])
      : null;

    if (
      requestVersion !== suggestionRequestVersion ||
      activeId !== customer.id ||
      activeKey !== cacheKey
    ) {
      return;
    }

    suggestionElement.textContent = reply;
    useButton.disabled = false;
  };

  if (suggestionCache.has(cacheKey)) {
    showSuggestion(suggestionCache.get(cacheKey));
    return;
  }

  try {
    let request = suggestionRequests.get(cacheKey);

    if (!request) {
      request = fetch(`${API_BASE_URL}/api/suggest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerId: customerMemoryId,
          customerName: customer.name,
          conversationId: customer.conversationId || customer.ticket,
          message: latest.text,
          ...orderContext
        })
      }).then(async response => {
        let data;

        try {
          data = await response.json();
        } catch {
          throw new Error("The AI server returned an invalid response.");
        }

        if (!response.ok) {
          throw new Error(data.error || `AI server error (${response.status}).`);
        }

        if (!data || typeof data.reply !== "string" || !data.reply.trim()) {
          throw new Error("The AI server returned an empty suggestion.");
        }

        const reply = data.reply.trim();
        suggestionCache.set(cacheKey, reply);
        return reply;
      }).finally(() => {
        suggestionRequests.delete(cacheKey);
      });

      suggestionRequests.set(cacheKey, request);
    }

    showSuggestion(await request);

  } catch (error) {
    console.error("AI suggestion failed:", error);
    showSuggestion(makeFallbackSuggestion(latest.text, customer));
  }
}

function makeFallbackSuggestion(text, customer) {
  const name = customer.name.split(" ")[0] || "there";
  const message = text.toLowerCase();
  let reply;

  if (/refund|money back|return/.test(message)) {
    reply = `I understand you're asking about a return or refund, ${name}. Could you share the order number and a little more detail?`;
  } else if (/late|delay|where.*order|shipping|tracking|deliver/.test(message)) {
    reply = `I understand you're asking about your order, ${name}. I don't have a verified shipping update to share. Could you confirm the order number?`;
  } else if (/broken|damaged|not working|defect/.test(message)) {
    reply = `I'm sorry to hear that, ${name}. Could you describe the issue and share the order number?`;
  } else {
    reply = `I understand, ${name}. Could you tell me a bit more about what you need help with?`;
  }

  return `Fallback (rule-based): ${reply}`;
}

// ==========================================
// ADD MESSAGE
// ==========================================

async function addMessage(id, from, text) {
  const customer = state.customers[id];
  const cleanText = String(text || "").trim();

  if (!customer || !cleanText) return false;

  const now = Date.now();
  const latestMessage = customer.messages[customer.messages.length - 1];

  const message = {
    from,
    text: cleanText,
    time: formatTime(now),
    createdAt: now
  };

  if (supabaseClient) {
    try {
      const savedRecord = await saveMessageToSupabase(customer, message);
      message.id = savedRecord.id;
      message.createdAt = new Date(savedRecord.created_at).getTime() || now;
      message.time = formatTime(message.createdAt);
    } catch (error) {
      console.error("Message could not be saved:", error);
      alert("Message could not be saved. Please check your connection and try again.");
      return false;
    }
  }

  if (
    from === "agent" &&
    latestMessage &&
    latestMessage.from === "customer" &&
    latestMessage.createdAt
  ) {
    const seconds = Math.max(0, Math.round((now - latestMessage.createdAt) / 1000));
    state.responseTimes.push(seconds);
    state.responseTimes = state.responseTimes.slice(-100);
  }

  customer.messages.push(message);

  customer.activity.push([
    from === "agent" ? "↗" : "✉",
    from === "agent" ? "Reply sent" : "Customer replied",
    `Today · ${timeNow()}`
  ]);

  if (from === "customer") {
    customer.unread = activeId !== id;
  } else if (activeId === id) {
    customer.unread = false;
  }

  saveState();

  if (activeId === id) renderConversation();

  renderList();
  renderDashboard();

  return true;
}

// ==========================================
// SEND AGENT MESSAGE
// ==========================================


async function sendMessage(text) {
  const customer = current();
  const message = String(text || "").trim();

  if (!customer || !message || customer.resolved || sendingMessage) return;

  const id = activeId;

  // Capture the latest genuine customer message before adding our reply.
  // Simulated demo replies must not be stored as real customer interactions.
  const latestRealCustomerMessage = [...(customer.messages || [])]
    .reverse()
    .find(item => item.from === "customer");

  const canRemember =
    latestRealCustomerMessage &&
    !latestRealCustomerMessage.simulated;

  sendingMessage = true;
  setDisabled("messageForm", true);

  try {
    // 1. Save the approved agent reply to Supabase.
    const saved = await addMessage(id, "agent", message);
    if (!saved) return;

    if (activeId === id && $("messageInput")) {
      $("messageInput").value = "";
    }

    // 2. Save the genuine customer interaction to Hindsight.
    if (canRemember) {
      try {
        const response = await fetch(`${API_BASE_URL}/api/remember`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            customerId: customer.dbId || customer.id,
            customerMessage: latestRealCustomerMessage.text,
            agentReply: message
          })
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "Hindsight save failed.");
        }

        console.log("Hindsight memory saved:", data.message);

      } catch (memoryError) {
        console.error("Hindsight memory error:", memoryError);

        alert(
          "Your reply was sent, but Hindsight could not save the interaction. Check the backend terminal."
        );
      }
    } else {
      console.log(
        "Hindsight skipped: latest customer message was simulated or unavailable."
      );
    }

    // 3. Simulate a customer response for the demo only.
    const targetCustomer = state.customers[id];

    if (!targetCustomer || targetCustomer.resolved) return;

    if ($("typingText")) {
      $("typingText").textContent =
        `${targetCustomer.name.split(" ")[0]} is typing...`;
    }

    if (replyTimers[id]) clearTimeout(replyTimers[id]);
    if (typingTimers[id]) clearTimeout(typingTimers[id]);

    if ($("typingIndicator")) {
      $("typingIndicator").hidden = activeId !== id;
    }

    const simulatedResponse = simulateCustomerReply(message);

    typingTimers[id] = setTimeout(() => {
      if (activeId === id && $("typingIndicator")) {
        $("typingIndicator").hidden = false;
      }
    }, 1200);

    replyTimers[id] = setTimeout(async () => {
      const latestCustomer = state.customers[id];

      if (!latestCustomer || latestCustomer.resolved) {
        clearTypingForCustomer(id);
        return;
      }

      // Demo-only response. Never save it to Hindsight or Supabase.
      addSimulatedCustomerMessage(id, simulatedResponse);
      clearTypingForCustomer(id);
    }, 2200);

  } finally {
    sendingMessage = false;
    setDisabled("messageForm", false);

    const activeCustomer = current();

    if ($("messageInput")) {
      $("messageInput").disabled = Boolean(activeCustomer?.resolved);
    }
  }
}


function clearTypingForCustomer(id) {
  if (typingTimers[id]) clearTimeout(typingTimers[id]);
  if (replyTimers[id]) clearTimeout(replyTimers[id]);

  delete typingTimers[id];
  delete replyTimers[id];

  if (activeId === id && $("typingIndicator")) {
    $("typingIndicator").hidden = true;
  }
}

function addSimulatedCustomerMessage(id, text) {
  const customer = state.customers[id];
  if (!customer) return;

  const now = Date.now();

  customer.messages.push({
    from: "customer",
    text,
    time: formatTime(now),
    createdAt: now,
    simulated: true
  });

  customer.activity.push([
    "✉",
    "Simulated customer reply",
    `Demo · ${timeNow()}`
  ]);

  customer.unread = activeId !== id;

  saveState();

  if (activeId === id) renderConversation();

  renderList();
  renderDashboard();
}

// ==========================================
// SIMULATED CUSTOMER RESPONSE
// ==========================================

function simulateCustomerReply(text) {
  const message = text.toLowerCase();

  if (/order number|share.*order|confirm.*order/.test(message)) {
    return "Sure, I can share those details. Please let me know what else you need.";
  }

  if (/refund|return/.test(message)) {
    return "Thanks for explaining the process. What should I do next?";
  }

  if (/tracking|shipping|carrier|delivery/.test(message)) {
    return "Got it, thanks for checking. Please keep me updated if anything changes.";
  }

  if (/password|login|account/.test(message)) {
    return "I tried that and it helped. Thank you!";
  }

  return "Thanks for the quick response. I appreciate your help!";
}

// ==========================================
// TICKET PRIORITY
// ==========================================

async function changePriority(priority) {
  const customer = current();
  if (!customer) return;

  const oldPriority = customer.priority;
  const requestVersion = ++priorityRequestVersion;

  customer.priority = priority;

  if (supabaseClient) {
    try {
      await updateConversationInSupabase(customer);
    } catch (error) {
      if (requestVersion === priorityRequestVersion) {
        customer.priority = oldPriority;
        $("prioritySelect").value = oldPriority;
      }

      console.error("Priority update failed:", error);
      alert("Could not update priority in Supabase.");
      return;
    }
  }

  customer.activity.push(["⚑", "Priority changed", `Today · ${priority}`]);

  saveState();
  renderList();
  renderConversation();
  renderDashboard();
}

// ==========================================
// RESOLVE / REOPEN TICKET
// ==========================================

async function toggleResolution() {
  const customer = current();
  if (!customer) return;

  const oldResolved = customer.resolved;
  const oldResolvedAt = customer.resolvedAt;
  const requestVersion = ++resolutionRequestVersion;

  customer.resolved = !customer.resolved;
  customer.resolvedAt = customer.resolved ? todayKey() : null;

  if (supabaseClient) {
    try {
      await updateConversationInSupabase(customer);
    } catch (error) {
      if (requestVersion === resolutionRequestVersion) {
        customer.resolved = oldResolved;
        customer.resolvedAt = oldResolvedAt;
      }

      console.error("Ticket update failed:", error);
      alert("Could not update ticket status in Supabase.");
      renderConversation();
      return;
    }
  }

  customer.activity.push([
    customer.resolved ? "✓" : "↻",
    customer.resolved ? "Ticket resolved" : "Ticket reopened",
    `Today · ${timeNow()}`
  ]);

  if (customer.resolved) clearTypingForCustomer(customer.id);

  saveState();
  renderList();
  renderConversation();
  renderDashboard();
}

// ==========================================
// SAVE INTERNAL NOTE
// ==========================================

async function saveNote() {
  const customer = current();
  if (!customer) return;

  const content = $("internalNote").value.trim();
  setText("noteFeedback", "Saving...");

  try {
    if (supabaseClient) {
      await saveNoteToSupabase(customer, content);
    }

    customer.note = content;
    delete noteDrafts[activeId];
    saveState();

    setText(
      "noteFeedback",
      supabaseClient ? "Saved to Supabase" : "Saved in this browser"
    );
  } catch (error) {
    console.error("Note save failed:", error);
    setText("noteFeedback", "Could not save note. Try again.");
    return;
  }

  setTimeout(() => {
    if ($("noteFeedback")) setText("noteFeedback", "");
  }, 2200);
}

// ==========================================
// SUMMARY METRICS
// ==========================================

function renderMetrics() {
  const customers = Object.values(state.customers);

  const openTickets = customers.filter(customer => !customer.resolved).length;

  const waiting = customers.filter(customer => {
    if (customer.resolved) return false;

    const latest = customer.messages[customer.messages.length - 1];

    return latest &&
      latest.from === "customer" &&
      !isClosingMessage(latest.text);
  }).length;

  const resolvedToday = customers.filter(customer =>
    customer.resolved && customer.resolvedAt === todayKey()
  ).length;

  const times = state.responseTimes || [];
  const average = times.length
    ? times.reduce((sum, value) => sum + value, 0) / times.length
    : null;

  let formattedAverage = "—";

  if (average !== null) {
    if (average < 60) formattedAverage = `${Math.round(average)} sec`;
    else if (average < 3600) formattedAverage = `${Math.round(average / 60)} min`;
    else formattedAverage = `${(average / 3600).toFixed(1)} hr`;
  }

  setText("openTicketsMetric", openTickets);
  setText("waitingMetric", waiting);
  setText("resolvedMetric", resolvedToday);
  setText("responseMetric", formattedAverage);
}

// ==========================================
// ISSUE TYPE CLASSIFICATION
// ==========================================

function getIssueType(customer) {
  const text = customer.messages
    .filter(message => message.from === "customer")
    .map(message => message.text)
    .join(" ")
    .toLowerCase();

  if (/refund|money back|return/.test(text)) return "Refunds";
  if (/cancel|cancellation/.test(text)) return "Cancellation";
  if (/shipping|tracking|delivery|late|delay|order/.test(text)) return "Shipping";
  if (/broken|damaged|defect|not working/.test(text)) return "Product";
  if (/password|login|sign in|account/.test(text)) return "Account";

  return "Other";
}

// ==========================================
// ACTIVITY CHART
// ==========================================

function renderIssueChart() {
  const counts = {
    Shipping: 0,
    Refunds: 0,
    Product: 0,
    Account: 0,
    Cancellation: 0,
    Other: 0
  };

  Object.values(state.customers).forEach(customer => {
    counts[getIssueType(customer)]++;
  });

  const max = Math.max(1, ...Object.values(counts));

  $("issueChart").innerHTML = Object.entries(counts)
    .map(([label, count]) => {
      const percentage = (count / max) * 100;

      return `
        <div class="chart-row">
          <span class="chart-label">${escapeHtml(label)}</span>
          <div class="chart-track">
            <div class="chart-bar" style="width: ${percentage}%"></div>
          </div>
          <span class="chart-value">${count}</span>
        </div>
      `;
    }).join("");
}

// ==========================================
// ACTIVITY PAGE SUMMARY
// ==========================================

function renderActivitySummary() {
  const customers = Object.values(state.customers);

  setText("activityTotal", customers.length);
  setText("activityOpen", customers.filter(customer => !customer.resolved).length);
  setText("activityResolved", customers.filter(customer => customer.resolved).length);
}

// ==========================================
// RENDER DASHBOARD
// ==========================================

function renderDashboard() {
  renderMetrics();
  renderIssueChart();
  renderActivitySummary();
}

// ==========================================
// PAGE NAVIGATION
// ==========================================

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

// ==========================================
// EVENT LISTENERS
// ==========================================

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
  const customer = current();
  const suggestion = $("suggestionText").textContent.trim();

  if (!customer || customer.resolved || !suggestion) return;
  if (suggestion.startsWith("Couldn't generate") ||
      suggestion.startsWith("✦ Recalling") ||
      suggestion.startsWith("No customer")) return;

  $("messageInput").value = suggestion;
  $("messageInput").focus();
});

$("prioritySelect").addEventListener("change", event => {
  changePriority(event.target.value);
});

$("resolveBtn").addEventListener("click", () => {
  toggleResolution();
});

$("saveNote").addEventListener("click", () => {
  saveNote();
});

$("internalNote").addEventListener("input", event => {
  noteDrafts[activeId] = event.target.value;
});

$("searchInput").addEventListener("input", renderList);

$("inboxNav").addEventListener("click", () => showPage("inbox"));
$("activityNav").addEventListener("click", () => showPage("activity"));

document.querySelectorAll(".filter-tab").forEach(button => {
  button.addEventListener("click", () => {
    activeFilter = button.dataset.filter;

    document.querySelectorAll(".filter-tab").forEach(tab => {
      tab.classList.toggle("active", tab === button);
    });

    renderList();
  });
});

document.addEventListener("keydown", event => {
  if (
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "k"
  ) {
    event.preventDefault();
    $("searchInput").focus();
  }
});

// ==========================================
// INITIALIZE APPLICATION
// ==========================================

async function initializeApp() {
  loadLocalData();

  $("conversationList").innerHTML =
    '<div class="empty-list">Loading conversations...</div>';

  try {
    if (supabaseInitializationError) {
      throw supabaseInitializationError;
    }

    if (supabaseClient) {
      await loadFromSupabase();
    } else {
      if (!state.customers || Object.keys(state.customers).length === 0) {
        state.customers = cloneData(seedCustomers);
      }

      Object.values(state.customers).forEach(ensureCustomerShape);
    }

    if (!Object.keys(state.customers).length) {
      throw new Error("No customers were found.");
    }

    if (!state.customers[activeId]) {
      activeId = Object.keys(state.customers)[0];
    }

    if (current()) current().unread = false;

    saveState();
    renderList();
    renderConversation();
    renderDashboard();
    showPage("inbox");

    console.log("Orbitdesk is ready!");
  } catch (error) {
    console.error("Orbitdesk initialization failed:", error);

    $("conversationList").innerHTML = `
      <div class="empty-list">
        Could not load the inbox.<br>
        Check the connection, Supabase configuration and database permissions.
      </div>
    `;
  }
}

initializeApp();
