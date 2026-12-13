# Business Documentation

> **Audience:** HR, learning, operations, and service teams who own employee
> lifecycle data and need to keep the HR System and Learning System aligned.

This example describes a practical business workflow for a fictional
organisation. When an employee joins or their details change, the HR System is
the source of truth. The integration makes the corresponding information
available to the Learning System so the employee can be provisioned, updated,
or deactivated appropriately.

## The employee lifecycle

1. An employee joins the organisation in the HR System.
2. A join Event records the employee's identity and employment details.
3. A Learning System Action creates or reconciles the employee record needed
   for learning assignment and access.
4. Later HR System changes, such as a name, department, or manager change,
   produce an update Event and a corresponding Learning System Action.
5. A daily Sync Job checks a complete HR System snapshot against Learning
   System evidence to find missed changes or discrepancies.

Every request is recorded through Trigger -> Action -> Result. A successful
acknowledgement means the Trigger was accepted; staff use durable Results and
reconciliation status to verify the Learning System outcome.

## Initial population and ongoing operation

Before the scheduled process operates normally, an initial Bootstrap compares
the existing HR System and Learning System records. Operators review proposed
matches, ambiguous cases, and unmanaged records. Only reviewed proposals
should be activated, and the project records the resulting Actions.

After Bootstrap, the daily process reconciles the HR System snapshot with the
Learning System. The business policy determines whether a missing or changed
record should be created, updated, deactivated, or left for human review.

## Ownership and safeguards

- HR System teams own employee identity and source-data correction.
- Learning System teams own destination access, learning policy, and
  operational recovery.
- Integration operators own review, schedule control, failure investigation,
  and evidence that delivery completed.
- Sensitive credentials and employee data stay outside source control and are
  exposed only to the services and operators that need them.

The implementation uses System-neutral language in this section. Adapter names
and database choices are technical deployment details, not requirements of the
business process.

Add business pages here when a real client introduces departments, learning
programs, assignments, approvals, service levels, or escalation practices.
Keep schemas and operator commands in the technical section.
