import type { DepartmentLite } from '#/lib/types'

export interface ResolvedApprover {
  approverUserId: number | null
  departmentName: string
}

/**
 * 纯函数：根据 DooTask 组织部门树解析成员周报的直属审批人。
 * 规则：
 * 1. 普通成员：取其所属部门中第一个 owner_userid > 0 && owner_userid !== submitterUserId 作为直属审批人。
 * 2. 部门负责人本人提交：沿 parent_id 向上查找上级部门的 owner_userid（带环检测防死循环）。
 * 3. 无部门 / 顶级负责人 / 独立模式：返回 approverUserId: null（由调用方平滑回退至全局管理员）。
 */
export function resolveDepartmentApprover(params: {
  submitterUserId: number
  userDepartments: Array<DepartmentLite>
  allDepartments: Array<DepartmentLite>
}): ResolvedApprover {
  const { submitterUserId, userDepartments, allDepartments } = params
  if (!userDepartments || userDepartments.length === 0) {
    return { approverUserId: null, departmentName: '' }
  }

  const deptById = new Map<number, DepartmentLite>()
  for (const d of allDepartments) {
    if (d.id > 0) deptById.set(d.id, d)
  }
  for (const d of userDepartments) {
    if (d.id > 0 && !deptById.has(d.id)) {
      deptById.set(d.id, d)
    }
  }

  // 1. 优先检查直属部门中非本人的负责人
  for (const dept of userDepartments) {
    if (dept.ownerUserId > 0 && dept.ownerUserId !== submitterUserId) {
      return {
        approverUserId: dept.ownerUserId,
        departmentName: dept.name,
      }
    }
  }

  // 2. 提交人本人是部门负责人（或直属部门未设负责人）：向上查找上级部门负责人
  for (const dept of userDepartments) {
    const visited = new Set<number>([dept.id])
    let parentId = dept.parentId
    while (parentId > 0 && !visited.has(parentId)) {
      visited.add(parentId)
      const parent = deptById.get(parentId)
      if (!parent) break
      if (parent.ownerUserId > 0 && parent.ownerUserId !== submitterUserId) {
        return {
          approverUserId: parent.ownerUserId,
          departmentName: dept.name,
        }
      }
      parentId = parent.parentId
    }
  }

  return {
    approverUserId: null,
    departmentName: userDepartments[0]?.name ?? '',
  }
}
