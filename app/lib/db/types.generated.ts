// GENERATED FILE -- DO NOT EDIT BY HAND.
//
// Written by scripts/generate-db-types.mjs from the live database schema.
// Re-run after any schema change:  node scripts/generate-db-types.mjs
//
// 65 tables, 0 view(s), 739 columns.

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export interface Tables {
  accounts: {
    id: string
    email: string
    password_hash: string | null
    must_change_password: boolean
    email_verified_at: string | null
    password_changed_at: string | null
    last_sign_in_at: string | null
    created_at: string
    updated_at: string
  }
  airlines: {
    code: string
    name: string
    first_seen_at: string
    last_seen_at: string
  }
  airports: {
    code: string
    name: string
    city: string
    country_code: string
    kind: string
    scheduled: boolean
    city_search: string
    name_search: string
    terms_search: string
  }
  amadeus_session: {
    id: number
    session_id: string
    expires_at: string
    updated_at: string
  }
  approval_chain_templates: {
    id: string
    tmc_id: string
    name: string
    code: string | null
    description: string | null
    mode: string
    quorum: string
    tiers: Json
    version: number
    updated_by: string | null
    created_at: string
    client_id: string | null
  }
  approval_tier_approvers: {
    client_id: string
    template_id: string
    tier: number
    approver_type: string
    approver_user_id: string | null
    min_band_rank: number | null
    assigned_by: string | null
    assigned_at: string
    tmc_id: string | null
  }
  approvals: {
    id: string
    client_id: string
    booking_id: string | null
    approver_id: string
    tier: number
    status: string
    reason: string | null
    actioned_at: string | null
    escalates_at: string | null
    created_at: string
    verdict: string | null
    decision_note: string | null
    chain_template_id: string | null
    tmc_id: string | null
    trip_id: string | null
    escalated_from: string | null
    claim_id: string | null
  }
  audit_log: {
    id: string
    client_id: string | null
    tmc_id: string | null
    user_id: string | null
    action: string
    entity_type: string
    entity_id: string
    metadata: Json
    created_at: string
  }
  auth_attempts: {
    id: number
    key: string
    at: string
  }
  auth_tokens: {
    id: string
    account_id: string
    purpose: string
    created_at: string
    expires_at: string
    consumed_at: string | null
    created_by: string | null
  }
  band_approval_templates: {
    client_id: string
    band_code: string
    category: string
    template_id: string
    assigned_at: string
    assigned_by: string | null
    tmc_id: string | null
  }
  bands: {
    id: string
    client_id: string
    code: string
    label: string
    rank: number
    created_at: string
    tmc_id: string | null
  }
  bookings: {
    id: string
    client_id: string
    employee_id: string
    booking_type: string
    status: string
    policy_status: string
    total_cost: number
    provider_order_id: string | null
    pnr: string | null
    itinerary: Json
    traveler_snapshot: Json
    created_at: string
    updated_at: string
    trip_id: string | null
    provider: string | null
    session_id: string | null
    search_key: string | null
    amadeus_key: string | null
    pricing_key: string | null
    is_ndc: boolean | null
    ticket_numbers: string[] | null
    fare_breakdown: Json | null
    policy_verdict: string | null
    policy_verdict_detail: Json | null
    result_index: string | null
    resolved_deal_codes: Json | null
    resolved_fop: Json | null
    sell_total: number | null
    commercials: Json | null
    share_token: string | null
    tmc_id: string | null
    booked_by: string
    confirmed_by: string | null
    policy_reason_code: string | null
    policy_reason_note: string | null
    purpose: string
    for_guest: boolean
    cancelled_at: string | null
    cancelled_by: string | null
    cancellation_reason: string | null
    cancellation: Json | null
    cancel_started_at: string | null
    airline_pnr: string | null
    pair_id: string | null
    fare_rules: Json | null
    provider_unconfirmed: string | null
    provider_unconfirmed_at: string | null
    choice_context: Json | null
    requested_total: number | null
  }
  branches: {
    id: string
    tmc_id: string
    name: string
    branch_no: string | null
    profit_centre_code: string | null
    gst_number: string | null
    gst_name: string | null
    gst_email: string | null
    gst_contact: string | null
    gst_address_1: string | null
    gst_address_2: string | null
    country: string
    gst_state: string | null
    gst_city: string | null
    gst_zip: string | null
    iata_number: string | null
    office_id: string | null
    is_head_office: boolean
    status: string
    created_by: string | null
    created_at: string
    updated_at: string
    updated_by: string | null
  }
  bucket_clients: {
    bucket_id: string
    client_id: string
    created_at: string
    tmc_id: string | null
  }
  buckets: {
    id: string
    tmc_id: string
    name: string
    code: string | null
    description: string | null
    created_by: string | null
    created_at: string
    updated_at: string
    updated_by: string | null
  }
  cities: {
    id: number
    country_code: string
    region_code: string | null
    name: string
    ascii_name: string
    population: number
  }
  client_default_approval_templates: {
    client_id: string
    category: string
    template_id: string
    assigned_at: string
    assigned_by: string | null
    tmc_id: string | null
  }
  client_expense_categories: {
    id: string
    client_id: string
    tmc_id: string | null
    code: string
    name: string | null
    gl_code: string | null
    active: boolean
    created_at: string
    updated_at: string
  }
  client_groups: {
    id: string
    tmc_id: string
    name: string
    city: string | null
    country: string | null
    created_at: string
    group_code: string | null
    contact_first_name: string | null
    contact_last_name: string | null
    contact_email: string | null
    contact_mobile: string | null
    bill_to_address_1: string | null
    bill_to_address_2: string | null
    bill_to_state: string | null
    bill_to_pincode: string | null
  }
  client_gst_registrations: {
    id: string
    client_id: string
    gstin: string | null
    gst_holder: string | null
    email: string | null
    contact: string | null
    address_1: string | null
    address_2: string | null
    city: string | null
    state: string | null
    country: string | null
    zip: string | null
    registration_date: string | null
    valid_from: string | null
    valid_to: string | null
    cost_centre_id: string | null
    is_primary: boolean
    created_at: string
    tmc_id: string | null
  }
  client_mandatory_info: {
    id: string
    client_id: string
    code: string
    description: string | null
    type: string | null
    gds_entry: string | null
    value_prefix: string | null
    is_mandatory: boolean
    created_at: string
    tmc_id: string | null
  }
  client_policy_groups: {
    client_id: string
    policy_group_id: string
    assigned_at: string
    assigned_by: string | null
    tmc_id: string | null
  }
  clients: {
    id: string
    tmc_id: string | null
    name: string
    status: string
    settings: Json
    created_at: string
    setup_completed: boolean
    setup_completed_at: string | null
    size: string | null
    currency: string
    country: string | null
    timezone: string
    booking_mode: string
    client_group_id: string | null
    managed_by: string | null
    registered_address: string | null
    industry: string | null
    primary_contact_phone: string | null
    branch_id: string | null
    client_code: string | null
    sap_customer_code: string | null
    sap_group_code: string | null
    email: string | null
    phone: string | null
    address_1: string | null
    address_2: string | null
    city: string | null
    state: string | null
    pincode: string | null
    collections_name: string | null
    collections_email: string | null
    collections_mobile: string | null
    booking_activation: boolean
    hold_activation: boolean
    dom_ticketing: boolean
    intl_ticketing: boolean
    hold_auto_issue: boolean
    sbt_ticketing: boolean
    policy_controlling: boolean
    personal_bookings_allowed: boolean
    agency_fop_allowed: boolean
    corporate_fop_allowed: boolean
    discount_active: boolean
    processing_fee_active: boolean
    air_approval_mode: string
    hotel_approval_mode: string
    bta_cta_allowed: boolean
    bta_cta_manual_allowed: boolean
    fop_priority: string[]
    markup_active: boolean
    trip_approval_mode: string
    guest_bookings_allowed: boolean
    out_of_policy_reason_required: boolean
    out_of_policy_handling: string
    duplicate_booking_check: string
    within_policy_approval: string | null
    fare_rise_reapproval: number | null
    fare_rise_reapproval_unit: string
    approval_escalation_hours: number | null
    ticket_footer_text: string | null
    refund_markup: boolean
    refund_processing_fee: boolean
    tmc_cancellation_fee: number
    tmc_cancellation_fee_unit: string
    gst_rate: number
    expenses_enabled: boolean
    expense_max_age_days: number
    expense_receipt_required_above: number
    expense_approval_mode: string
  }
  commercial_coverage: {
    tmc_id: string
    client_id: string
    ord: number
    client_name: string
    markup: string | null
    markup_via: string | null
    discount: string | null
    discount_via: string | null
    fee: string | null
    fee_via: string | null
    net_percent: number | null
    loss_making: boolean
    ambiguous: boolean
    varies_by_category: string[]
    switched_off: string[]
  }
  commercial_rule_assignments: {
    id: string
    tmc_id: string
    rule_id: string
    kind: string
    client_id: string | null
    client_group_id: string | null
    bucket_id: string | null
    created_by: string | null
    created_at: string
  }
  commercial_rules: {
    id: string
    tmc_id: string
    kind: string
    category_id: string
    airline_code: string | null
    cabin: string | null
    rbd_spec: string | null
    fare_type: string
    calc_type: string
    calc_on: string
    rate: number
    calc_basis: string | null
    exclude_tax_codes: string[] | null
    include_ssr: boolean | null
    valid_from: string | null
    valid_to: string | null
    active: boolean
    notes: string | null
    created_by: string | null
    created_at: string
    updated_at: string
  }
  cost_centres: {
    id: string
    client_id: string
    code: string
    name: string
    created_at: string
    tmc_id: string | null
  }
  countries: {
    code: string
    iso3: string
    name: string
    phone_code: string | null
  }
  coverage_state: {
    tmc_id: string
    deal_codes_changes: number
    deal_codes_built_from: number | null
    deal_codes_built_on: string | null
    commercials_changes: number
    commercials_built_from: number | null
    commercials_built_on: string | null
  }
  credit_note_counters: {
    tmc_id: string
    financial_year: string
    last_no: number
  }
  deal_code_assignments: {
    id: string
    tmc_id: string
    deal_code_id: string
    kind: string
    client_id: string | null
    client_group_id: string | null
    bucket_id: string | null
    created_by: string | null
    created_at: string
  }
  deal_code_categories: {
    id: string
    tmc_id: string
    code: string
    label: string
    active: boolean
    created_at: string
  }
  deal_code_category_types: {
    category_id: string
    code_type: string
    allowed: boolean
  }
  deal_code_coverage: {
    tmc_id: string
    client_id: string
    ord: number
    client_name: string
    airline: string
    code_type: string
    code: string
    via: string
    ambiguous: boolean
    beat: Json
    beat_more: number
  }
  deal_codes: {
    id: string
    tmc_id: string
    category_id: string
    airline_code: string
    code: string
    code_type: string
    flight_spec: string | null
    sales_from: string | null
    sales_to: string | null
    travel_from: string | null
    travel_to: string | null
    active: boolean
    notes: string | null
    created_by: string | null
    created_at: string
    updated_at: string
  }
  employee_approval_templates: {
    employee_id: string
    category: string
    template_id: string
    assigned_at: string
    assigned_by: string | null
  }
  employee_client_access: {
    employee_id: string
    client_id: string
    granted_by: string | null
    granted_at: string
    tmc_id: string | null
  }
  employee_permissions: {
    employee_id: string
    permission_key: string
    granted_by: string | null
    granted_at: string
  }
  employees: {
    id: string
    client_id: string | null
    tmc_id: string | null
    band_id: string | null
    manager_id: string | null
    full_name: string
    email: string
    role: string
    department: string | null
    cost_centre: string | null
    band_code: string | null
    band_rank: number | null
    traveler_profile: Json
    status: string
    created_at: string
    invited_by: string | null
    invited_at: string | null
    onboarding_method: string
    first_login_completed: boolean
    client_group_id: string | null
    auth_user_id: string | null
    top_of_hierarchy: boolean
    designation: string | null
    branch_id: string | null
    tenant_tmc_id: string | null
  }
  expense_claim_counters: {
    client_id: string
    tmc_id: string | null
    financial_year: string
    last_no: number
  }
  expense_claims: {
    id: string
    client_id: string
    tmc_id: string | null
    employee_id: string
    claim_no: string
    title: string
    purpose: string | null
    trip_id: string | null
    status: string
    total_claimed: number
    total_approved: number | null
    policy_verdict: string | null
    declared_at: string
    submitted_at: string
    decided_at: string | null
    reimbursed_at: string | null
    reimbursed_by: string | null
    reimbursement_ref: string | null
    reimbursement_mode: string | null
    created_at: string
    updated_at: string
  }
  expense_items: {
    id: string
    client_id: string
    tmc_id: string | null
    employee_id: string
    claim_id: string | null
    receipt_id: string | null
    category_code: string
    merchant: string | null
    expense_date: string
    amount: number
    original_currency: string | null
    original_amount: number | null
    description: string | null
    payment_mode: string
    trip_id: string | null
    cost_centre_id: string | null
    billable: boolean
    vendor_gstin: string | null
    invoice_no: string | null
    invoice_no_norm: string | null
    taxable_value: number | null
    cgst: number | null
    sgst: number | null
    igst: number | null
    cess: number | null
    no_receipt_reason: string | null
    read: Json | null
    policy_flags: Json | null
    risk: Json | null
    line_status: string
    reject_reason: string | null
    created_at: string
    updated_at: string
  }
  expense_receipts: {
    id: string
    client_id: string
    tmc_id: string | null
    employee_id: string
    filename: string
    content_type: string
    size: number
    sha256: string
    phash: string | null
    bytes: Buffer
    evidence: Json | null
    quality: Json | null
    uploaded_at: string
  }
  fop_assignments: {
    id: string
    tmc_id: string
    fop_id: string
    kind: string
    client_id: string | null
    client_group_id: string | null
    bucket_id: string | null
    created_by: string | null
    created_at: string
    is_active: boolean
  }
  fop_gds_entries: {
    id: string
    tmc_id: string
    code: string
    label: string
    active: boolean
    created_at: string
  }
  fop_payment_types: {
    id: string
    tmc_id: string
    code: string
    label: string
    requires_card: boolean
    active: boolean
    created_at: string
  }
  forms_of_payment: {
    id: string
    tmc_id: string
    label: string
    fop_type: string
    payer: string
    card_type: string | null
    last4: string | null
    expiry_month: number | null
    expiry_year: number | null
    gds_alias: string | null
    branch_id: string | null
    owner_client_id: string | null
    owner_employee_id: string | null
    airline_code: string | null
    rbd_spec: string | null
    active: boolean
    notes: string | null
    created_by: string | null
    created_at: string
    updated_at: string
    fop_code: string | null
    gds_entry_id: string | null
    payment_type_id: string | null
    is_default: boolean
  }
  platform_admins: {
    user_id: string
    email: string | null
    note: string | null
    created_at: string
  }
  policy_group_band_ranks: {
    policy_group_id: string
    band_rank: number
  }
  policy_groups: {
    id: string
    name: string
    description: string | null
    created_at: string
    tmc_id: string
    code: string | null
  }
  policy_rules: {
    id: string
    client_id: string | null
    tmc_id: string | null
    band_id: string | null
    travel_type: string
    limit_key: string
    limit_value: number | null
    locked: boolean
    version: number
    updated_by: string | null
    created_at: string
    policy_group_id: string | null
    deleted_at: string | null
    band_code: string | null
    limit_bool: boolean | null
    limit_list: string[] | null
  }
  price_quotes: {
    id: string
    client_id: string
    employee_id: string
    amadeus_key: string
    reference_no: string
    pricing_key: string
    provider: string
    result_index: string | null
    airline_components: Json
    commercials: Json
    sell_total: number
    created_at: string
    expires_at: string
    tmc_id: string | null
    priced_by: string
    fare_conditions: Json | null
    fare_rules: Json | null
    search_key: string | null
  }
  provider_credentials: {
    id: number
    provider: string
    base_url: string
    client_code: string
    username: string
    password_sealed: string
    updated_by: string | null
    updated_at: string
  }
  rate_limits: {
    key: string
    window_start: string
    n: number
  }
  refund_attachments: {
    id: string
    refund_id: string
    client_id: string
    tmc_id: string | null
    filename: string
    content_type: string
    size: number
    bytes: Buffer
    uploaded_by: string | null
    uploaded_at: string
  }
  refunds: {
    id: string
    client_id: string
    tmc_id: string | null
    booking_id: string
    passenger_index: number
    ticket_number: string | null
    status: string
    lines: Json | null
    refund_amount: number | null
    airline_refund: number | null
    tmc_retained: number | null
    credit_note_no: string | null
    refund_date: string | null
    mode: string | null
    remark: string | null
    processed_by: string | null
    processed_at: string | null
    rejected_reason: string | null
    created_at: string
    updated_at: string
  }
  regions: {
    country_code: string
    code: string
    name: string
  }
  schema_migrations: {
    filename: string
    sha256: string
    applied_at: string
  }
  search_fares: {
    id: string
    search_key: string
    client_id: string
    tmc_id: string | null
    traveller_id: string
    created_at: string
    flights: Json
  }
  sessions: {
    id: string
    account_id: string
    created_at: string
    last_seen_at: string
    idle_expires_at: string
    absolute_expires_at: string
    revoked_at: string | null
    revoked_reason: string | null
    ip: string | null
    user_agent: string | null
  }
  signin_challenges: {
    id: string
    private_key: Json
    created_at: string
    expires_at: string
  }
  tmcs: {
    id: string
    name: string
    status: string
    settings: Json
    created_at: string
  }
  trip_expenses: {
    id: string
    trip_id: string
    client_id: string
    created_by: string
    expense_type: string
    amount: number
    currency: string
    description: string | null
    receipt_url: string | null
    expense_date: string | null
    created_at: string
    updated_at: string
    tmc_id: string | null
  }
  trips: {
    id: string
    client_id: string
    created_by: string
    name: string | null
    description: string | null
    travel_date: string | null
    status: string
    created_at: string
    updated_at: string
    tmc_id: string | null
    arranged_by: string | null
    travel_type: string | null
    billable: boolean
    project: string | null
    currency: string
    budget_amount: number | null
    cost_centre_id: string | null
    approval_status: string
    submitted_at: string | null
  }
}

export interface Views {

}

export type TableName = keyof Tables
export type Row<T extends TableName> = Tables[T]
export type ViewRow<V extends keyof Views> = Views[V]
